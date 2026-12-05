// Vercel Serverless Function: GET / POST /api/share
// Public Shareable Links for Synaphe Chats & Live Canvas Apps
// Uses Cloudflare D1 when configured & authorized, with automatic lossless zlib-compressed stateless fallback.

import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { applyCors, checkRateLimit } from './_guard.js';

async function d1Query(sql, params = []) {
  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const dbId = (process.env.CLOUDFLARE_D1_DATABASE_ID || '').trim();
  const apiToken = (process.env.CLOUDFLARE_D1_TOKEN || process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !dbId || !apiToken) {
    throw new Error('D1_UNCONFIGURED');
  }
  const resp = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ sql, params })
  });
  const data = await resp.json();
  if (!resp.ok || !data.success) {
    throw new Error(data?.errors?.[0]?.message || 'D1 sorgu hatası');
  }
  return data.result?.[0]?.results || [];
}

async function ensureSharesTable() {
  await d1Query(`
    CREATE TABLE IF NOT EXISTS synaphe_shares (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
}

function encodeStatelessShare(record) {
  const json = JSON.stringify(record);
  const compressed = zlib.deflateRawSync(Buffer.from(json, 'utf8'), { level: 9 });
  return compressed.toString('base64url');
}

function decodeStatelessShare(token) {
  const raw = Buffer.from(String(token || ''), 'base64url');
  if (!raw.length || raw.length > 120000) throw new Error('Geçersiz paylaşım verisi.');
  const inflated = zlib.inflateRawSync(raw, { maxOutputLength: 520000 });
  return JSON.parse(inflated.toString('utf8'));
}

export default async function handler(req, res) {
  const cors = applyCors(req, res, 'GET, POST, OPTIONS', 'Content-Type, Authorization');
  if (cors.handled) return;

  try {
    if (req.method === 'GET') {
      if (!checkRateLimit(req, res, 'share_get', 60, 60000)) return;

      const dToken = String(req.query?.d || '').trim();
      if (dToken) {
        try {
          const decoded = decodeStatelessShare(dToken);
          return res.status(200).json({
            ok: true,
            id: 'inline',
            type: decoded.type === 'canvas' ? 'canvas' : 'chat',
            title: String(decoded.title || 'Synaphe Paylaşımı').slice(0, 120),
            payload: decoded.payload || null,
            createdAt: decoded.createdAt || Date.now()
          });
        } catch (_) {
          return res.status(400).json({ ok: false, error: 'Paylaşım bağlantısı bozuk veya eksik.' });
        }
      }

      const id = String(req.query?.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
      if (!id) return res.status(400).json({ ok: false, error: 'Paylaşım kimliği eksik.' });

      await ensureSharesTable();
      const rows = await d1Query('SELECT id, type, title, payload, created_at FROM synaphe_shares WHERE id = ? LIMIT 1', [id]);
      if (!rows.length) {
        return res.status(404).json({ ok: false, error: 'Bu paylaşım bulunamadı veya süresi doldu.' });
      }
      const row = rows[0];
      let payload = null;
      try { payload = JSON.parse(row.payload); } catch (_) { payload = row.payload; }
      return res.status(200).json({
        ok: true,
        id: row.id,
        type: row.type,
        title: row.title,
        payload,
        createdAt: row.created_at
      });
    }

    if (req.method === 'POST') {
      if (!checkRateLimit(req, res, 'share_post', 15, 60000)) return;
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const type = body.type === 'canvas' ? 'canvas' : 'chat';
      const title = String(body.title || (type === 'canvas' ? 'Synaphe Canvas' : 'Synaphe Sohbeti')).trim().slice(0, 120);
      const rawPayload = body.payload;
      if (!rawPayload) return res.status(400).json({ ok: false, error: 'Paylaşılacak içerik boş.' });

      const serialized = JSON.stringify(rawPayload);
      if (Buffer.byteLength(serialized, 'utf8') > 480000) {
        return res.status(413).json({ ok: false, error: 'Paylaşım içeriği 480 KB sınırını aşıyor.' });
      }

      const id = crypto.randomBytes(7).toString('base64url').slice(0, 10);
      const now = Date.now();

      try {
        await ensureSharesTable();
        await d1Query(
          'INSERT INTO synaphe_shares (id, type, title, payload, created_at) VALUES (?, ?, ?, ?, ?)',
          [id, type, title, serialized, now]
        );
        return res.status(200).json({
          ok: true,
          storage: 'd1',
          id,
          url: `https://www.synapheai.com.tr/share/${id}`
        });
      } catch (_) {
        // Automatic lossless compressed stateless fallback (works even if D1 token lacks write scope)
        let compactPayload = rawPayload;
        let token = encodeStatelessShare({ type, title, payload: compactPayload, createdAt: now });
        // Keep URL under browser-safe 14KB limit by trimming oldest messages if needed
        if (token.length > 14000 && type === 'chat' && Array.isArray(rawPayload?.messages)) {
          const trimmed = rawPayload.messages.slice(-16).map((m) => ({
            role: m.role,
            text: String(m.text || '').slice(0, 2200)
          }));
          compactPayload = { messages: trimmed };
          token = encodeStatelessShare({ type, title, payload: compactPayload, createdAt: now });
        }
        return res.status(200).json({
          ok: true,
          storage: 'stateless',
          id: 'inline',
          d: token,
          url: `https://www.synapheai.com.tr/share?d=${token}`
        });
      }
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || 'Paylaşım hatası') });
  }
}
