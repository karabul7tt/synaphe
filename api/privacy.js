// Vercel Serverless Function: POST /api/privacy
// Synaphe Eidetis v2 — Verified PII Privacy Shield API (Parity with Python eidetis/pii_guard.py)

import { applyCors, checkRateLimit } from './_guard.js';
import { redactPii } from './_pii.js';

export default async function handler(req, res) {
  const cors = applyCors(req, res, 'POST, OPTIONS');
  if (cors.handled) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!checkRateLimit(req, res, 'privacy', 60, 60000)) return;

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const text = String(body.text || '').slice(0, 20000);
    const out = redactPii(text);
    return res.status(200).json({
      hasPii: out.hasPii,
      count: out.count,
      categories: out.categories,
      redactedText: out.redactedText,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Gizlilik taraması başarısız', detail: String(err?.message || err) });
  }
}
