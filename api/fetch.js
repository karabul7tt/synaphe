// Vercel Serverless Function: GET/POST /api/fetch
// Synaphe Live URL, Article, Paper (arXiv) & GitHub Reader (SSRF-Hardened)

import { applyCors, checkRateLimit } from './_guard.js';

function isBlockedHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return true;
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|::1|\[::1\]|fc00:|fe80:|fd)/i.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  if (h.endsWith('.local') || h.endsWith('.internal')) return true;
  return false;
}

function normalizeSmartUrl(rawUrl) {
  const u = new URL(rawUrl);
  // Convert GitHub file viewer URLs directly to raw content for exact code reading
  if (u.hostname === 'github.com') {
    const m = u.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
    if (m) {
      return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
    }
  }
  return u.toString();
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function extractYouTubeId(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const h = u.hostname.replace(/^www\./, '').toLowerCase();
    if (h === 'youtu.be') return u.pathname.slice(1).split('/')[0].slice(0, 16);
    if (h === 'youtube.com' || h === 'm.youtube.com') {
      if (u.searchParams.get('v')) return u.searchParams.get('v').slice(0, 16);
      const sm = u.pathname.match(/^\/(shorts|embed|live)\/([^/?]+)/);
      if (sm) return sm[2].slice(0, 16);
    }
  } catch (_) {}
  return '';
}

async function fetchYouTubeClean(videoId, originalUrl, maxChars = 12000) {
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  let title = `YouTube Video (${videoId})`;
  let author = '';
  let description = '';
  let transcript = '';

  // 1. oEmbed metadata (fast, reliable)
  try {
    const oe = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`);
    if (oe.ok) {
      const meta = await oe.json();
      if (meta.title) title = String(meta.title).slice(0, 160);
      if (meta.author_name) author = String(meta.author_name).slice(0, 80);
    }
  } catch (_) {}

  // 2. Watch page player response -> description + captionTracks transcript
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    const resp = await fetch(watchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7'
      },
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (resp.ok) {
      const html = await resp.text();
      const descM = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
      if (descM) {
        try { description = JSON.parse(`"${descM[1]}"`).slice(0, 1600); } catch (_) {}
      }
      const capM = html.match(/"captionTracks":(\[[\s\S]*?\])/);
      if (capM) {
        try {
          const tracks = JSON.parse(capM[1]);
          const chosen = tracks.find(t => /^tr\b/i.test(t.languageCode || ''))
            || tracks.find(t => /^en\b/i.test(t.languageCode || ''))
            || tracks[0];
          if (chosen && chosen.baseUrl) {
            const capResp = await fetch(chosen.baseUrl);
            if (capResp.ok) {
              const xml = await capResp.text();
              const pieces = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/gi)]
                .map(m => decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim())
                .filter(Boolean);
              transcript = pieces.join(' ').slice(0, maxChars - 1800);
            }
          }
        } catch (_) {}
      }
    }
  } catch (_) {}

  const blocks = [
    `YouTube Videosu: ${title}${author ? ` — Kanal: ${author}` : ''}`,
    description ? `Video Açıklaması:\n${description}` : '',
    transcript ? `Video Transkripti (Altyazı):\n${transcript}` : '(Bu videoda erişilebilir otomatik altyazı bulunamadı; başlık ve açıklama üzerinden değerlendir.)'
  ].filter(Boolean);

  return {
    url: originalUrl,
    title,
    description: description.slice(0, 300),
    content: blocks.join('\n\n').slice(0, maxChars),
    contentType: 'youtube/transcript'
  };
}

export async function fetchUrlClean(rawUrl, maxChars = 12000) {
  const parsed = new URL(String(rawUrl || '').trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Yalnızca http ve https adresleri okunabilir.');
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error('Yerel veya özel ağ adreslerine erişilemez.');
  }

  const ytId = extractYouTubeId(parsed.toString());
  if (ytId) {
    return fetchYouTubeClean(ytId, parsed.toString(), maxChars);
  }

  const targetUrl = normalizeSmartUrl(parsed.toString());
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7500);

  try {
    const resp = await fetch(targetUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SynapheReader/5.0; +https://www.synapheai.com.tr)',
        'Accept': 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8'
      },
      signal: ctrl.signal
    });
    clearTimeout(timer);

    if (!resp.ok) {
      throw new Error(`Sayfa açılamadı (HTTP ${resp.status}).`);
    }

    // Re-check final redirected host for SSRF safety
    try {
      const finalHost = new URL(resp.url || targetUrl).hostname;
      if (isBlockedHost(finalHost)) {
        throw new Error('Yönlendirilen adres güvenlik politikasına aykırı.');
      }
    } catch (e) {
      if (e.message.includes('güvenlik')) throw e;
    }

    const ctype = String(resp.headers.get('content-type') || '').toLowerCase();
    if (!ctype.includes('text') && !ctype.includes('json') && !ctype.includes('xml') && !ctype.includes('javascript')) {
      throw new Error('Bu bağlantı metin tabanlı bir sayfa değil.');
    }

    const raw = (await resp.text()).slice(0, 350000);

    // Plain text / Markdown / JSON / Raw GitHub code
    if (ctype.includes('text/plain') || ctype.includes('json') || targetUrl.includes('raw.githubusercontent.com')) {
      return {
        url: parsed.toString(),
        title: parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname,
        description: '',
        content: raw.trim().slice(0, maxChars),
        contentType: ctype
      };
    }

    // HTML extraction
    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = decodeHtmlEntities(titleMatch ? titleMatch[1] : parsed.hostname).replace(/\s+/g, ' ').trim().slice(0, 160);

    const descMatch = raw.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
      || raw.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
    const description = decodeHtmlEntities(descMatch ? descMatch[1] : '').replace(/\s+/g, ' ').trim().slice(0, 320);

    // Prefer <article> or <main> if substantial
    const mainMatch = raw.match(/<(article|main)[^>]*>([\s\S]*?)<\/\1>/i);
    let bodyHtml = (mainMatch && mainMatch[2].length > 500) ? mainMatch[2] : raw;

    bodyHtml = bodyHtml
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<(nav|footer|aside|header)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<(h[1-4])[^>]*>([\s\S]*?)<\/\1>/gi, '\n\n## $2\n')
      .replace(/<(p|div|li|tr|br)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');

    const cleanText = decodeHtmlEntities(bodyHtml)
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, maxChars);

    return {
      url: parsed.toString(),
      title: title || parsed.hostname,
      description,
      content: cleanText,
      contentType: 'text/html'
    };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

export default async function handler(req, res) {
  const cors = applyCors(req, res, 'GET, POST, OPTIONS', 'Content-Type, Authorization');
  if (cors.handled) return;
  if (!checkRateLimit(req, res, 'fetch', 24, 60000)) return;

  try {
    const body = req.method === 'POST'
      ? (typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}))
      : {};
    const target = String(req.query?.url || body.url || '').trim();
    if (!target) {
      return res.status(400).json({ error: 'url parametresi gerekli.' });
    }
    const result = await fetchUrlClean(target, 14000);
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    return res.status(422).json({
      ok: false,
      error: String(err?.message || 'URL okunamadı.')
    });
  }
}
