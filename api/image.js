// Vercel Serverless Function: POST /api/image
// Fast, Zero-Timeout AI Image Generation:
//   1. Tries Gemini native image generation first (tight 4.5s timeout so Vercel never times out)
//   2. On 429/quota or timeout, translates/enhances prompt via Gemini 3.8 Flash (~1s)
//      and immediately returns a direct Pollinations Flux HD URL for client-side progressive rendering
//      (with turbo fallback URL), eliminating Vercel 502 timeouts completely.

import { applyCors, checkRateLimit, getGeminiApiKeys } from './_guard.js';

async function enhancePromptToEnglish(apiKey, rawPrompt) {
  if (!apiKey) return rawPrompt;
  for (const m of ['gemini-2.5-flash-lite', 'gemini-3-flash-preview']) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [{
              text: `Convert this image request into a hyper-literal, family-friendly (SFW), visually explicit English image-generation prompt (25 to 50 words, no quotes, no commentary). CRITICAL RULES:
1. If an animal's mate/partner/spouse is mentioned (e.g. "eşine sarılan goril"), ALWAYS specify BOTH are the same animal species (e.g. "two wild silverback gorillas gently hugging each other in a lush green rainforest, National Geographic wildlife photography") — NEVER write "wife" or "husband" for animals!
2. Translate Turkish foods/items into concrete visual details (e.g. "Adana dürüm" -> "a large rolled Turkish flatbread wrap filled with grilled spiced minced meat kebab, herbs, and tomatoes").
3. Keep every scene completely safe-for-work, clean, and unambiguous: ${rawPrompt}`
            }]
          }],
          generationConfig: { temperature: 0.35, maxOutputTokens: 512 }
        }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const data = await resp.json();
      const text = (data?.candidates?.[0]?.content?.parts || [])
        .filter(p => !p.thought && p.text)
        .map(p => p.text)
        .join(' ')
        .trim()
        .replace(/^["']|["']$/g, '');
      if (text && text.split(/\s+/).length >= 5) return text;
    } catch (_) {
      clearTimeout(timer);
      continue;
    }
  }
  return rawPrompt;
}

export default async function handler(req, res) {
  const cors = applyCors(req, res, 'GET, POST, OPTIONS', 'Content-Type, Authorization');
  if (cors.handled) return;

  // Same-origin image proxy for firewalled school/cafe Wi-Fi networks that block *.pollinations.ai
  if (req.method === 'GET' && req.query && req.query.proxy === '1') {
    if (!checkRateLimit(req, res, 'img_proxy', 20, 60000)) return;
    const rawP = String(req.query.p || '').trim().slice(0, 420);
    const seed = parseInt(String(req.query.s || '1'), 10) || Math.floor(Math.random() * 999999);
    if (!rawP) return res.status(400).end('Missing prompt');
    const enc = encodeURIComponent(rawP);
    const upstreamUrls = [
      `https://image.pollinations.ai/prompt/${enc}?width=768&height=768&model=turbo&nologo=true&seed=${seed}`,
      `https://image.pollinations.ai/prompt/${enc}?width=512&height=512&model=flux&nologo=true&seed=${seed}`
    ];
    for (const u of upstreamUrls) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8500);
      try {
        const r = await fetch(u, { headers: { 'User-Agent': 'SynapheAI/7.0' }, signal: ctrl.signal });
        clearTimeout(timer);
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 1500) {
            res.setHeader('Content-Type', r.headers.get('content-type') || 'image/jpeg');
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.status(200).send(buf);
          }
        }
      } catch (_) {
        clearTimeout(timer);
      }
    }
    return res.status(502).end('Image proxy unavailable');
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!checkRateLimit(req, res, 'image', 12, 60000)) return;

  const apiKeys = getGeminiApiKeys();
  const apiKey = apiKeys[0] || '';

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const prompt = String(body.prompt || '').trim().slice(0, 2000);
    const alreadyEnglish = Boolean(body.alreadyEnglish);
    if (!prompt) return res.status(400).json({ error: 'Görsel açıklaması boş olamaz.' });

    // 1. Try Gemini native image models with enough time (11s) for true prompt-accurate HD images (zero watermark!)
    const englishPrompt = alreadyEnglish ? prompt : await enhancePromptToEnglish(apiKey, prompt);

    if (apiKey) {
      for (const model of ['gemini-2.5-flash-image', 'gemini-3.1-flash-image']) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 11000);
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{
                role: 'user',
                parts: [{ text: `Create a vivid, photorealistic, high-resolution image that literally and accurately depicts every detail of this scene: ${englishPrompt}` }]
              }],
              generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
            }),
            signal: controller.signal
          });
          clearTimeout(timer);
          if (resp.status === 429) continue;
          if (resp.ok) {
            const data = await resp.json();
            const parts = data?.candidates?.[0]?.content?.parts || [];
            const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
            if (imgPart) {
              const mime = imgPart.inlineData.mimeType || 'image/png';
              return res.status(200).json({
                ok: true,
                model,
                imageUrl: `data:${mime};base64,${imgPart.inlineData.data}`,
                enhancedPrompt: englishPrompt,
                caption: 'Görselin hazır.'
              });
            }
          }
        } catch (_) {
          clearTimeout(timer);
        }
      }
    }

    // 2. Try Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell) — fast, high-quality, ZERO watermark!
    const cfAccount = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
    const cfToken = (process.env.CLOUDFLARE_AI_TOKEN || process.env.CLOUDFLARE_API_TOKEN || '').trim();
    let cfStatus = 0;
    if (cfAccount && cfToken) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      try {
        const cfResp = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${cfAccount}/ai/run/@cf/black-forest-labs/flux-1-schnell`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ prompt: englishPrompt, steps: 4 }),
            signal: ctrl.signal
          }
        );
        clearTimeout(timer);
        cfStatus = cfResp.status;
        if (cfResp.ok) {
          const ct = cfResp.headers.get('content-type') || '';
          if (ct.startsWith('image/')) {
            const buf = Buffer.from(await cfResp.arrayBuffer());
            if (buf.length > 2000) {
              return res.status(200).json({
                ok: true,
                model: 'cloudflare-flux-1-schnell',
                imageUrl: `data:${ct};base64,${buf.toString('base64')}`,
                enhancedPrompt: englishPrompt,
                caption: 'Görselin hazır.'
              });
            }
          } else {
            const cfData = await cfResp.json();
            const b64 = cfData?.result?.image;
            if (b64) {
              return res.status(200).json({
                ok: true,
                model: 'cloudflare-flux-1-schnell',
                imageUrl: `data:image/jpeg;base64,${b64}`,
                enhancedPrompt: englishPrompt,
                caption: 'Görselin hazır.'
              });
            }
          }
        }
      } catch (_) {
        clearTimeout(timer);
      }
    }

    // 3. Fallback: Flux HD with SFW safe=true + same-origin proxy fallback
    const seed = Math.floor(Math.random() * 999999);
    const enc = encodeURIComponent(englishPrompt.slice(0, 420));
    const imageUrl = `https://image.pollinations.ai/prompt/${enc}?width=1024&height=1024&model=flux&safe=true&nologo=true&enhance=true&seed=${seed}`;
    const fallbackUrl = `/api/image?proxy=1&p=${enc}&s=${seed}`;

    return res.status(200).json({
      ok: true,
      model: 'synaphe-flux-hd',
      imageUrl,
      fallbackUrl,
      enhancedPrompt: englishPrompt,
      caption: 'Görselin hazır.'
    });
  } catch (err) {
    return res.status(500).json({ error: 'Görsel üretim hatası', detail: String(err?.message || err) });
  }
}
