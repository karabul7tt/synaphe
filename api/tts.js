// Vercel Serverless Function: POST /api/tts
// Natural Neural Human Voice Engine for Synaphe Canlı Ses:
//   1. Primary: Gemini 2.5 Flash Native Neural TTS (PCM -> 24kHz WAV)
//   2. Fallback: Natural Turkish speech audio stream (audio/mpeg)

import { applyCors, checkRateLimit, getGeminiApiKeys } from './_guard.js';

function pcmToWav(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function splitForFallbackTts(text, maxLen = 175) {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + ' ' + s).trim().length <= maxLen) {
      cur = (cur + ' ' + s).trim();
    } else {
      if (cur) chunks.push(cur);
      if (s.length <= maxLen) {
        cur = s;
      } else {
        for (let i = 0; i < s.length; i += maxLen) {
          chunks.push(s.slice(i, i + maxLen));
        }
        cur = '';
      }
    }
  }
  if (cur) chunks.push(cur);
  return chunks.slice(0, 5);
}

export default async function handler(req, res) {
  const cors = applyCors(req, res, 'POST, OPTIONS', 'Content-Type, Authorization');
  if (cors.handled) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!checkRateLimit(req, res, 'tts', 25, 60000)) return;

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const raw = String(body.text || '').trim();
    const voice = String(body.voice || 'Aoede').trim();
    const cleanText = raw
      .replace(/```[\s\S]*?```/g, ' kod bloğu ')
      .replace(/[#*_`>~]/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 750);

    if (!cleanText) return res.status(400).json({ error: 'Metin boş.' });

    const apiKeys = getGeminiApiKeys();
    const apiKey = apiKeys[0] || '';

    // 1. Primary: Gemini Native Neural TTS
    if (apiKey) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7500);
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`;
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: cleanText }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voice }
                }
              }
            }
          }),
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (resp.ok) {
          const data = await resp.json();
          const part = (data?.candidates?.[0]?.content?.parts || []).find(p => p.inlineData && p.inlineData.data);
          if (part) {
            const mime = String(part.inlineData.mimeType || '');
            const rawBuf = Buffer.from(part.inlineData.data, 'base64');
            if (mime.includes('L16') || mime.includes('pcm')) {
              const rateMatch = mime.match(/rate=(\d+)/);
              const rate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
              const wav = pcmToWav(rawBuf, rate, 1, 16);
              res.setHeader('Content-Type', 'audio/wav');
              res.setHeader('Cache-Control', 'no-store');
              return res.status(200).send(wav);
            }
            res.setHeader('Content-Type', mime || 'audio/mpeg');
            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).send(rawBuf);
          }
        }
      } catch (_) {
        clearTimeout(timer);
      }
    }

    // 2. Clean Fallback: Natural Turkish MP3 audio synthesis
    const chunks = splitForFallbackTts(cleanText, 170);
    const mp3Parts = [];
    for (const ch of chunks) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      try {
        const gUrl = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob&tl=tr&q=${encodeURIComponent(ch)}`;
        const r = await fetch(gUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (r.ok) {
          const b = Buffer.from(await r.arrayBuffer());
          if (b.length > 256) mp3Parts.push(b);
        }
      } catch (_) {
        clearTimeout(timer);
      }
    }

    if (mp3Parts.length) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(Buffer.concat(mp3Parts));
    }

    return res.status(503).json({ error: 'TTS şu an kullanılamıyor.' });
  } catch (err) {
    return res.status(500).json({ error: 'TTS hatası', detail: String(err?.message || err) });
  }
}
