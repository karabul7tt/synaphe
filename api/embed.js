// Vercel Serverless Function: POST /api/embed
// Synaphe Semantic Vector Embedding API (Gemini Embeddings -> 256-dim compact vectors)

import { applyCors, checkRateLimit, getGeminiApiKeys } from './_guard.js';

const EMBED_MODELS = ['gemini-embedding-001', 'text-embedding-004'];

export default async function handler(req, res) {
  const cors = applyCors(req, res, 'POST, OPTIONS', 'Content-Type, Authorization');
  if (cors.handled) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!checkRateLimit(req, res, 'embed', 45, 60000)) return;

  const keys = getGeminiApiKeys();
  if (!keys.length) {
    return res.status(503).json({ ok: false, error: 'GEMINI_API_KEY tanımlı değil.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const rawTexts = Array.isArray(body.texts) ? body.texts : (body.text ? [body.text] : []);
    const texts = rawTexts
      .map(t => String(t || '').trim().slice(0, 1200))
      .filter(Boolean)
      .slice(0, 40);

    if (!texts.length) {
      return res.status(400).json({ ok: false, error: 'En az bir metin gerekli.' });
    }

    for (const model of EMBED_MODELS) {
      for (const apiKey of keys) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 9000);
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents?key=${encodeURIComponent(apiKey)}`;
          const requests = texts.map(t => ({
            model: `models/${model}`,
            content: { parts: [{ text: t }] },
            outputDimensionality: 256
          }));
          const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requests }),
            signal: ctrl.signal
          });
          clearTimeout(timer);
          if (!resp.ok) continue;
          const data = await resp.json();
          const list = (data?.embeddings || []).map(e => Array.isArray(e?.values) ? e.values : []);
          if (list.length === texts.length && list[0].length > 0) {
            return res.status(200).json({ ok: true, model, dim: list[0].length, embeddings: list });
          }
        } catch (_) {
          clearTimeout(timer);
        }
      }
    }

    return res.status(502).json({ ok: false, error: 'Embedding üretilemedi.' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || 'Sunucu hatası') });
  }
}
