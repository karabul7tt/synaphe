// Shared Security, CORS, Rate Limiting & Multi-Key Rotation Guard for Synaphe Vercel APIs

const ALLOWED_ORIGINS = new Set([
  'https://www.synapheai.com.tr',
  'https://synapheai.com.tr'
]);

const RATE_BUCKETS = new Map();

export function applyCors(req, res, methods = 'GET, POST, OPTIONS', headers = 'Content-Type, Authorization') {
  const origin = String(req.headers?.origin || '').trim();
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);

  if (origin && (ALLOWED_ORIGINS.has(origin) || isLocal)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else if (!origin) {
    // Native apps / server-to-server / curl without Origin header
    res.setHeader('Access-Control-Allow-Origin', 'https://www.synapheai.com.tr');
  } else {
    // Disallowed third-party browser origin
    res.setHeader('Access-Control-Allow-Origin', 'https://www.synapheai.com.tr');
    res.setHeader('Vary', 'Origin');
  }

  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', headers);

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return { handled: true, allowed: true };
  }

  if (origin && !ALLOWED_ORIGINS.has(origin) && !isLocal) {
    res.status(403).json({ error: 'Bu kaynaktan API erişimine izin verilmiyor.' });
    return { handled: true, allowed: false };
  }

  return { handled: false, allowed: true };
}

export function checkRateLimit(req, res, bucketName, maxRequests = 30, windowMs = 60000) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = fwd || req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
  const key = `${bucketName}:${ip}`;
  const now = Date.now();

  // Periodic cleanup to keep warm serverless memory bounded
  if (RATE_BUCKETS.size > 2000) {
    for (const [k, v] of RATE_BUCKETS.entries()) {
      if (now - v.start > windowMs * 2) RATE_BUCKETS.delete(k);
    }
  }

  const entry = RATE_BUCKETS.get(key);
  if (!entry || now - entry.start > windowMs) {
    RATE_BUCKETS.set(key, { start: now, count: 1 });
    return true;
  }

  entry.count += 1;
  if (entry.count > maxRequests) {
    const retrySec = Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000));
    res.setHeader('Retry-After', String(retrySec));
    res.status(429).json({
      error: `Çok fazla istek gönderildi. Lütfen ${retrySec} saniye sonra tekrar dene.`,
      retryAfter: retrySec
    });
    return false;
  }
  return true;
}

export function getGeminiApiKeys() {
  const poolRaw = [
    process.env.GEMINI_API_KEYS || '',
    process.env.GEMINI_API_KEY || ''
  ].join(',');
  const seen = new Set();
  const keys = [];
  for (const part of poolRaw.split(/[\n,;]+/)) {
    const k = part.trim();
    if (k && !seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  return keys;
}

export function getSigningSecret() {
  const secret = (process.env.AUTH_SECRET || process.env.GEMINI_API_KEY || '').trim();
  if (!secret) {
    throw new Error('AUTH_SECRET ortam değişkeni tanımlı değil.');
  }
  return secret;
}
