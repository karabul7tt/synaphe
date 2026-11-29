// Vercel Serverless Function: POST /api/image
// Fast, Zero-Timeout AI Image Generation:
//   1. Tries Gemini native image generation first (tight 4.5s timeout so Vercel never times out)
//   2. On 429/quota or timeout, translates/enhances prompt via Gemini 3.8 Flash (~1s)
//      and immediately returns a direct Pollinations Flux HD URL for client-side progressive rendering
//      (with turbo fallback URL), eliminating Vercel 502 timeouts completely.

async function enhancePromptToEnglish(apiKey, rawPrompt) {
  if (!apiKey) return rawPrompt;
  for (const m of ['gemini-2.5-flash-lite', 'gemini-3.8-flash', 'gemini-3-flash-preview']) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [{
              text: `Translate and enhance this image request into a vivid, cinematic, ultra-detailed English image-generation prompt (15 to 40 words, no quotes, no commentary): ${rawPrompt}`
            }]
          }],
          generationConfig: { temperature: 0.4, maxOutputTokens: 512 }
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
      if (text && text.split(/\s+/).length >= 4) return text;
    } catch (_) {
      clearTimeout(timer);
      continue;
    }
  }
  return rawPrompt;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  // Same-origin image proxy for firewalled school/cafe Wi-Fi networks that block *.pollinations.ai
  if (req.method === 'GET' && req.query && req.query.proxy === '1') {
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

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const prompt = String(body.prompt || '').trim().slice(0, 2000);
    const alreadyEnglish = Boolean(body.alreadyEnglish);
    if (!prompt) return res.status(400).json({ error: 'Görsel açıklaması boş olamaz.' });

    // 1. Fast attempt with Gemini native image model (4.5s cap so Vercel never 502s)
    if (apiKey) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const model = 'gemini-2.5-flash-image';
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              role: 'user',
              parts: [{ text: `Generate a high-resolution, richly detailed, visually stunning image: ${prompt}` }]
            }],
            generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
          }),
          signal: controller.signal
        });
        clearTimeout(timer);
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
              caption: 'Görselin hazır.'
            });
          }
        }
      } catch (_) {
        clearTimeout(timer);
      }
    }

    // 2. Instant Flux HD direct URL + same-origin proxy fallback (for firewalled school/cafe Wi-Fi)
    const englishPrompt = alreadyEnglish ? prompt : await enhancePromptToEnglish(apiKey, prompt);
    const seed = Math.floor(Math.random() * 999999);
    const enc = encodeURIComponent(englishPrompt.slice(0, 420));
    const imageUrl = `https://image.pollinations.ai/prompt/${enc}?width=1024&height=1024&model=flux&nologo=true&seed=${seed}`;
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
