// Vercel Serverless Function: POST /api/chat
// Synaphe AI v4 — Frontier Agentic, Multimodal & Cognitive Memory Engine:
//   - Principal-Engineer System Architecture (code, debugging, artifacts, data analysis, strategy)
//   - Deep Mode -> Gemini 2.5 Pro + Gemini 2.5 Flash (thinkingBudget: 8192)
//   - Live URL Reader (automatically fetches & reads https:// links pasted by user)
//   - Live Google Search Grounding + clickable web source citations
//   - Multimodal Vision & Multi-File Analysis (up to 6 images/code/data files)
//   - Self-contained Live HTML Artifact generation + Eidetis AGM Memory Graph

import { applyCors, checkRateLimit, getGeminiApiKeys } from './_guard.js';
import { fetchUrlClean } from './fetch.js';
import { redactPii, buildMemoryReceipts, scanPromptInjection } from './_pii.js';

const BALANCED_MODELS = [
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite'
];

const DEEP_MODELS = [
  'gemini-3.1-pro-preview',
  'gemini-2.5-pro',
  'gemini-3-flash-preview',
  'gemini-2.5-flash'
];

function needsDeepReasoning(msg, mode, attachmentsCount = 0) {
  if (mode === 'deep') return true;
  if (attachmentsCount > 0) return true;
  const s = msg.toLowerCase();
  if (msg.length > 220) return true;
  return /\b(kod|code|python|javascript|typescript|swift|sql|react|fastapi|html|css|oyun|web sitesi|uygulama|dashboard|mimari|algoritma|hata|bug|debug|refactor|kanıt|ispat|teorem|analiz|strateji|karşılaştır|planla|optimize|matematik|integral|türev|api|veritabanı|sistem tasarımı|neden|nasıl çalışır|detaylı|kapsamlı|incele|makale|rapor|tez|bitirme|tübitak)\b/i.test(s);
}

function needsLiveSearch(msg) {
  const s = msg.toLowerCase();
  return /\b(bugün|güncel|son dakika|haber|hava durumu|dolar|euro|altın|bitcoin|btc|eth|kur|kaç tl|fiyatı|maç|skor|seçim|2025|2026|2027|şimdi|canlı|borsa|bist|kim kazandı|son durum|yeni sürüm|en son|en iyi|hangi model|piyasa|ücreti|fiyatları|çıkış tarihi|duyuruldu|güncelleme)\b/i.test(s);
}

function needsDeepResearch(msg, flag) {
  if (flag) return true;
  const s = msg.toLowerCase();
  return /\b(derin araştır|derin araştırma|kapsamlı rapor|araştır ve raporla|detaylı araştır|karşılaştırmalı rapor|literatür taraması|deep research)\b/i.test(s);
}

function needsSpecialistCouncil(msg, flag) {
  if (flag) return true;
  const s = msg.toLowerCase();
  return /\b(uzman konseyi|konsey|hangi kararı|hangisini seçmeliyim|artı eksi|artıları ve eksileri|karar analizi|stratejik karar|risk analizi|şeytanın avukatı|çoklu perspektif|iki seçenek|kararsızım)\b/i.test(s);
}

// Safely fetch & extract readable text from up to 3 URLs mentioned in user's message
async function fetchReferencedUrls(msg) {
  const urls = [...new Set(msg.match(/https?:\/\/[^\s<>"')]+/gi) || [])].slice(0, 3);
  if (!urls.length) return { urlContext: '', urlSources: [] };
  const results = await Promise.allSettled(urls.map(u => fetchUrlClean(u, 6500)));
  const blocks = [];
  const urlSources = [];
  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value?.content) continue;
    const { url, title, description, content } = r.value;
    urlSources.push({ title: String(title || url).slice(0, 60), url });
    blocks.push(
      `--- CANLI WEB SAYFASI / BELGE OKUNDU ---\nBaşlık: ${title}\nAdres: ${url}${description ? `\nÖzet: ${description}` : ''}\nİçerik:\n${content}`
    );
  }
  return { urlContext: blocks.join('\n\n'), urlSources };
}

// Multi-Agent 3-Perspective Specialist Council (Parallel Execution)
async function runSpecialistCouncil({ apiKey, message, memoryContext }) {
  const roles = [
    {
      role: 'Stratejist',
      prompt: 'Sen Kıdemli Stratejist ve Ürün Liderisin. Kullanıcının sorusunu uzun vadeli değer, büyüme, fırsat maliyeti ve rekabet avantajı açısından değerlendir. Kısa, keskin ve somut 3-4 cümle yaz.'
    },
    {
      role: 'Eleştirmen & Risk Analisti',
      prompt: 'Sen Şeytanın Avukatı ve Risk Analistisin. Gizli varsayımları, olası başarısızlık senaryolarını, kör noktaları ve maliyet/zaman tuzaklarını acımasızca ama yapıcı biçimde tespit et. Kısa ve somut 3-4 cümle yaz.'
    },
    {
      role: 'Mühendis & Uygulayıcı',
      prompt: 'Sen Kıdemli Sistem Mühendisi ve Uygulayıcısın. En pratik, hemen hayata geçirilebilir, ölçülebilir ilk adımı ve teknik/operasyonel gerçekçiliği değerlendir. Kısa ve somut 3-4 cümle yaz.'
    }
  ];

  const userPrompt = `Kullanıcı Bağlamı:\n${String(memoryContext || '').slice(0, 1400)}\n\nKarar / Soru:\n${message}`;
  const calls = roles.map(async (r) => {
    const res = await callGeminiModel({
      apiKey,
      model: 'gemini-2.5-flash',
      systemInstruction: r.prompt,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      useSearch: false,
      useThinking: false,
      thinkingBudget: 0,
      timeoutMs: 8500
    });
    return {
      role: r.role,
      verdict: res.ok && res.text ? res.text.trim().slice(0, 900) : ''
    };
  });

  const settled = await Promise.allSettled(calls);
  return settled
    .filter(s => s.status === 'fulfilled' && s.value.verdict)
    .map(s => s.value);
}

function extractMetaTags(rawText) {
  let reply = String(rawText || '').trim();
  let facts = [];
  let tasks = [];
  let imagePrompt = '';

  const memRegex = /<synaphe_memory>([\s\S]*?)<\/synaphe_memory>/i;
  const memMatch = reply.match(memRegex);
  if (memMatch) {
    reply = reply.replace(memRegex, '').trim();
    try {
      const parsed = JSON.parse(memMatch[1].trim());
      if (Array.isArray(parsed)) {
        facts = parsed.filter(f => f && f.relation && f.value);
      }
    } catch (_) {
      facts = [];
    }
  }

  const taskRegex = /<synaphe_tasks>([\s\S]*?)<\/synaphe_tasks>/i;
  const taskMatch = reply.match(taskRegex);
  if (taskMatch) {
    reply = reply.replace(taskRegex, '').trim();
    try {
      const parsed = JSON.parse(taskMatch[1].trim());
      if (Array.isArray(parsed)) {
        tasks = parsed.filter(t => t && t.title).slice(0, 6);
      }
    } catch (_) {
      tasks = [];
    }
  }

  const imgRegex = /<synaphe_image>([\s\S]*?)<\/synaphe_image>/i;
  const imgMatch = reply.match(imgRegex);
  if (imgMatch) {
    reply = reply.replace(imgRegex, '').trim();
    imagePrompt = String(imgMatch[1] || '').trim().slice(0, 600);
  }

  return { reply, facts, tasks, imagePrompt };
}

function extractGroundingSources(data) {
  const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const seen = new Set();
  const sources = [];
  for (const ch of chunks) {
    const uri = ch?.web?.uri;
    const title = ch?.web?.title;
    if (uri && !seen.has(uri)) {
      seen.add(uri);
      sources.push({ title: String(title || uri).slice(0, 60), url: uri });
      if (sources.length >= 4) break;
    }
  }
  return sources;
}

const PERSONA_PROMPTS = {
  general: '',
  architect: 'UZMAN ROLÜN: Kıdemli Yazılım Mimarı & Full-Stack Mühendis. Temiz mimari, tasarım desenleri, performans, güvenlik ve üretime hazır eksiksiz kod önceliğindir.',
  academic: 'UZMAN ROLÜN: Akademik Araştırmacı & Bilim İnsanı. Titiz metodoloji, formel terminoloji, eleştirel değerlendirme ve yapılandırılmış akademik üslup kullan.',
  english: 'UZMAN ROLÜN: Kişisel İngilizce Koçu. Kullanıcının İngilizce cümlelerini nazikçe düzelt, daha doğal (native) alternatifler öner ve gerektiğinde Türkçe kısa açıklamalarla pratik yaptır.',
  strategist: 'UZMAN ROLÜN: Ürün & İş Stratejisti. Karar çerçeveleri, pazar/rekabet analizi, risk-ödül tabloları ve somut adım adım eylem planları sun.'
};

// =========================================================================
// 1. SAFE DETERMINISTIC MATH EVALUATOR (Zero-Injection Whitelist Engine)
// =========================================================================
function safeEvaluateMath(expr) {
  const raw = String(expr || '').trim().slice(0, 240);
  if (!raw) return { ok: false, error: 'Boş ifade' };
  let cleaned = raw
    .replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/π/gi, 'PI')
    .replace(/\^/g, '**');
  // Strict character & identifier whitelist
  if (/[^0-9a-zA-Z_+\-*/%().,\s]/.test(cleaned)) {
    return { ok: false, error: 'İzin verilmeyen karakter' };
  }
  const allowedIds = new Set([
    'PI', 'E', 'sqrt', 'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
    'log', 'log10', 'ln', 'exp', 'pow', 'round', 'floor', 'ceil', 'min', 'max', 'fact'
  ]);
  const ids = cleaned.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) || [];
  for (const id of ids) {
    if (!allowedIds.has(id)) return { ok: false, error: `Bilinmeyen fonksiyon: ${id}` };
  }
  try {
    const fact = (n) => {
      const k = Math.floor(Number(n));
      if (k < 0 || k > 170) throw new Error('Faktöriyel aralığı 0..170');
      let r = 1;
      for (let i = 2; i <= k; i++) r *= i;
      return r;
    };
    const fn = new Function(
      'PI', 'E', 'sqrt', 'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
      'log', 'log10', 'ln', 'exp', 'pow', 'round', 'floor', 'ceil', 'min', 'max', 'fact',
      `"use strict"; return (${cleaned});`
    );
    const val = fn(
      Math.PI, Math.E, Math.sqrt, Math.abs, Math.sin, Math.cos, Math.tan, Math.asin, Math.acos, Math.atan,
      Math.log, Math.log10, Math.log, Math.exp, Math.pow, Math.round, Math.floor, Math.ceil, Math.min, Math.max, fact
    );
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return { ok: false, error: 'Geçersiz sayısal sonuç' };
    }
    const formatted = Number.isInteger(val) ? String(val) : Number(val.toPrecision(12)).toString();
    return { ok: true, expression: raw, result: formatted };
  } catch (e) {
    return { ok: false, error: String(e?.message || 'Hesaplanamadı') };
  }
}

// =========================================================================
// 2. AUTOMATIC DOMAIN MASTER ROUTER (Dynamic Discipline Expertise Injection)
// =========================================================================
function detectDomainPlaybook(msg) {
  const s = String(msg || '').toLowerCase();
  const matched = [];

  if (/\b(kod|code|python|javascript|typescript|react|next|node|sql|fastapi|django|swift|kotlin|java|c\+\+|rust|go|html|css|api|bug|hata|debug|refactor|mimari|veritabanı|docker|git|algoritma|uygulama|web sitesi|dashboard|oyun|güvenlik|auth|jwt|regex)\b/i.test(s)) {
    matched.push({
      name: 'Yazılım & Sistem Mimarisi',
      rules: 'Üretime hazır, sıfır placeholder içeren eksiksiz kod yaz. Güvenlik (OWASP/XSS/SQLi/SSRF), zaman/bellek karmaşıklığı (Big-O), kenar durumlar ve hata yönetimini içten içe doğrula.'
    });
  }
  if (/\b(matematik|integral|türev|limit|matris|olasılık|istatistik|denklem|fizik|kimya|elektrik|devre|termodinamik|hesapla|yüzde|faiz|oran|karekök|logaritma|vektör|lineer|diferansiyel|formül|\d+\s*[*\/+\-^]\s*\d+)\b/i.test(s)) {
    matched.push({
      name: 'Matematik, Fizik & Mühendislik',
      rules: 'Her adımı formel türetmeyle göster, birimleri kontrol et, ara ve nihai sayısal değerleri araç çıktılarıyla çift doğrula; tüm formülleri temiz LaTeX ($...$ / $$...$$) ile yaz.'
    });
  }
  if (/\b(makale|tez|tübitak|bitirme|literatür|hipotez|metodoloji|deney|benchmark|f1|p-değeri|akademik|atıf|kaynakça|bildiri|araştırma|ieee|apa|rapor)\b/i.test(s)) {
    matched.push({
      name: 'Akademik & Bilimsel Araştırma',
      rules: 'Bilimsel metodoloji, ölçülebilir metrikler, yanlışlanabilir hipotezler ve eleştirel/nesnel akademik üslup kullan; doğrulanmamış kaynak veya sayı asla uydurma.'
    });
  }
  if (/\b(iş planı|girişim|startup|pazarlama|bütçe|finans|yatırım|vergi|kdv|maaş|sözleşme|hukuk|kvkk|kanun|dilekçe|strateji|rekabet|fiyatlandırma|kpi|roi|kariyer|cv|mülakat)\b/i.test(s)) {
    matched.push({
      name: 'İş, Finans, Strateji & Hukuk',
      rules: 'Türkiye piyasa/mevzuat bağlamını gözet; karar matrisi, risk-getiri dengesi, somut rakamlar ve uygulanabilir adım adım eylem planı sun.'
    });
  }
  if (/\b(sağlık|belirti|ilaç|beslenme|diyet|antrenman|egzersiz|uyku|stres|kaygı|psikoloji|terapi|odaklanma|tükenmişlik)\b/i.test(s)) {
    matched.push({
      name: 'Sağlık & Psikoloji',
      rules: 'Kanıta dayalı, net, empatik ve yapılandırılmış rehberlik sun; kritik tıbbi kırmızı bayraklarda uzman hekim değerlendirmesini açıkça vurgula.'
    });
  }
  if (/\b(çevir|translate|ingilizce|english|grammar|düzelt|yeniden yaz|mail yaz|e-posta|sunum metni|hikaye|makale yaz|slogan|metin yazarlığı)\b/i.test(s)) {
    matched.push({
      name: 'Dil, Çeviri & İletişim',
      rules: 'Anadil doğallığında, bağlam ve tonu koruyarak doğrudan kullanıma hazır, cilalı metinler üret.'
    });
  }

  return matched.slice(0, 2);
}

// =========================================================================
// 3. AUTONOMOUS REACT TOOL-CALLING LOOP (Native Gemini Function Calling)
// =========================================================================
function shouldRunAutonomousTools(msg, attachmentsCount, deepResearch) {
  if (attachmentsCount > 0 || deepResearch) return false;
  if (msg.length < 16) return false;
  const s = msg.toLowerCase();
  // Skip trivial social greetings so casual chat stays instantaneous
  if (/^(selam|merhaba|naber|nasılsın|iyi geceler|günaydın|teşekkür|sağol|tamam|eyvallah|ok)\b[\s!?.]*$/i.test(s)) {
    return false;
  }
  // Trigger autonomous tool decision on calculations, current info, facts, comparisons, URLs, or complex multi-part queries
  return /\d+\s*[*\/+\-^%]\s*\d+|hesapla|faiz|kdv|yüzde|kaç eder|oran|fiyat|kur|dolar|euro|altın|haber|güncel|son sürüm|karşılaştır|doküman|resmi|2025|2026|2027|kimdir|ne zaman|nerede|hava durumu|bütçe|istatistik|maliyet/i.test(s)
    || msg.length > 140;
}

const AGENT_TOOL_DECLARATIONS = [{
  functionDeclarations: [
    {
      name: 'evaluate_math',
      description: 'Kesin ve hatasız matematiksel hesaplama yapar (aritmetik, üs, yüzde, karekök, trigonometri, logaritma, bileşik faiz, faktöriyel). Sayısal hesap gereken her durumda kafadan tahmin etmek yerine bunu çağır.',
      parameters: {
        type: 'OBJECT',
        properties: {
          expression: { type: 'STRING', description: 'Hesaplanacak matematik ifadesi, ör: "(145000 * 1.20) / 12" veya "sqrt(256) + pow(2, 10)"' }
        },
        required: ['expression']
      }
    },
    {
      name: 'web_search',
      description: 'Güncel web bilgisi, fiyatlar, yeni yazılım sürümleri, dokümantasyon, haberler, istatistikler veya doğrulanması gereken güncel olgular için canlı Google araması yapar.',
      parameters: {
        type: 'OBJECT',
        properties: {
          query: { type: 'STRING', description: 'Net ve hedefli arama sorgusu' }
        },
        required: ['query']
      }
    },
    {
      name: 'fetch_url',
      description: 'Belirli bir web sayfasının, makalenin veya GitHub dosyasının tam metin içeriğini okuyup getirir.',
      parameters: {
        type: 'OBJECT',
        properties: {
          url: { type: 'STRING', description: 'Okunacak tam https:// adresi' }
        },
        required: ['url']
      }
    }
  ]
}];

async function runAutonomousToolLoop({ apiKey, message, memoryContext, nowStr, emitStep }) {
  const toolNotes = [];
  const toolSources = [];
  const loopContents = [{
    role: 'user',
    parts: [{
      text: `Bugünün tarihi: ${nowStr}\nKısa kullanıcı bağlamı: ${String(memoryContext || '').slice(0, 600)}\n\nKullanıcı mesajı: ${message}`
    }]
  }];

  const plannerSystem = `Sen Synaphe'in otonom araç planlayıcısısın. Kullanıcının mesajını incele:
- Kesin sayısal hesaplama gerekiyorsa mutlaka evaluate_math çağır.
- Güncel bilgi, fiyat, sürüm, haber veya doğrulanması gereken dış olgu gerekiyorsa web_search çağır.
- Belirli bir web sayfası okunmalıysa fetch_url çağır.
- Araç gerekmiyorsa HİÇ araç çağırma, sadece "NO_TOOL" yaz. Maksimum 2 tur araç kullan.`;

  for (let round = 0; round < 2; round++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7500);
    let data = null;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: plannerSystem }] },
          contents: loopContents,
          tools: AGENT_TOOL_DECLARATIONS,
          generationConfig: { temperature: 0.1, maxOutputTokens: 512 }
        }),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (!resp.ok) break;
      data = await resp.json();
    } catch (_) {
      clearTimeout(timer);
      break;
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const fnCalls = parts.filter(p => p.functionCall).map(p => p.functionCall);
    if (!fnCalls.length) break;

    loopContents.push({ role: 'model', parts });
    const responseParts = [];

    for (const fc of fnCalls.slice(0, 3)) {
      const name = fc.name;
      const args = fc.args || {};

      if (name === 'evaluate_math') {
        const expr = String(args.expression || '');
        const calc = safeEvaluateMath(expr);
        if (emitStep) emitStep(calc.ok ? `Kesin hesaplama: ${expr} = ${calc.result}` : `Hesaplama kontrolü: ${expr}`);
        toolNotes.push(calc.ok ? `[KESİN HESAP] ${expr} = ${calc.result}` : `[HESAP HATASI] ${expr}: ${calc.error}`);
        responseParts.push({ functionResponse: { name, response: calc } });
      } else if (name === 'web_search') {
        const q = String(args.query || message).slice(0, 220);
        if (emitStep) emitStep(`Canlı web araması: "${q}"`);
        const sr = await callGeminiModel({
          apiKey,
          model: 'gemini-2.5-flash',
          systemInstruction: 'Verilen sorgu için güncel Google araması yap; somut verileri, tarihleri, sayıları ve doğrulanmış gerçekleri öz ve net biçimde listele.',
          contents: [{ role: 'user', parts: [{ text: q }] }],
          useSearch: true,
          useThinking: false,
          thinkingBudget: 0,
          timeoutMs: 9000
        });
        if (sr.ok && sr.text) {
          toolNotes.push(`[CANLI WEB ARAMA: "${q}"]\n${sr.text.slice(0, 3200)}`);
          if (Array.isArray(sr.sources)) toolSources.push(...sr.sources);
          responseParts.push({ functionResponse: { name, response: { ok: true, summary: sr.text.slice(0, 1500) } } });
        } else {
          responseParts.push({ functionResponse: { name, response: { ok: false, error: 'Arama sonucu alınamadı' } } });
        }
      } else if (name === 'fetch_url') {
        const target = String(args.url || '');
        if (emitStep) emitStep(`Web sayfası okunuyor: ${target.slice(0, 60)}`);
        try {
          const doc = await fetchUrlClean(target, 5500);
          toolSources.push({ title: String(doc.title || target).slice(0, 60), url: doc.url });
          toolNotes.push(`[OKUNAN SAYFA: ${doc.title} (${doc.url})]\n${doc.content}`);
          responseParts.push({ functionResponse: { name, response: { ok: true, title: doc.title, excerpt: doc.content.slice(0, 1400) } } });
        } catch (err) {
          responseParts.push({ functionResponse: { name, response: { ok: false, error: String(err?.message || 'Okunamadı') } } });
        }
      }
    }

    if (!responseParts.length) break;
    loopContents.push({ role: 'user', parts: responseParts });
  }

  return { toolNotes, toolSources };
}

function buildSystemInstruction(userName, memoryContext, nowStr, isDeep, domainPlaybooks = [], persona = 'general', customInstructions = '') {
  const knownName = userName && userName !== 'Kullanıcı' && userName !== 'Misafir';
  const nameLine = knownName
    ? `Kullanıcının adı: ${userName}. Gerektiğinde doğal biçimde adıyla hitap et.`
    : `Kullanıcının adını henüz bilmiyorsun; doğal hitap et ve asla "Misafir" veya "Kullanıcı" diye seslenme.`;

  const depthLine = isDeep
    ? `MOD: DERİN MÜHENDİSLİK, ÖZ-DENETİM & AKIL YÜRÜTME — Yanıtı göndermeden önce içsel doğrulama adımı uygula: (1) Tüm sayısal hesapları araç çıktılarıyla eşleştir, (2) Kod sözdizimini, importları ve kenar durumları kontrol et, (3) Doğrulanmamış hiçbir iddia veya uydurma kaynak bırakma, ardından eksiksiz ve üst düzey çözüm sun.`
    : `MOD: UYARLANABİLİR ÖNCÜ ZEKÂ — Sorunun doğasına göre hız ve derinliği otomatik dengele.`;

  const domainSection = domainPlaybooks.length
    ? `\nAKTİF ALAN UZMANLIĞI REHBERİ (OTOMATİK SEÇİLDİ):\n${domainPlaybooks.map(d => `- **${d.name}:** ${d.rules}`).join('\n')}\n`
    : '';
  const personaLine = PERSONA_PROMPTS[persona] ? `\n${PERSONA_PROMPTS[persona]}` : '';
  const customLine = customInstructions ? `\nKULLANICININ ÖZEL TALİMATLARI:\n${customInstructions}` : '';

  return `Sen SYNAPHE — kalıcı Eidetis bilişsel hafıza mimarisi (Zamansal Bilgi Grafiği, AGM İnanç Revizyonu, ACT-R 3-Hop Yayılan Aktivasyon, Wixted-Ebbinghaus bellek dinamikleri) üzerinde çalışan, her alanda uzmanlaşmış en üst düzey kişisel yapay zekâ asistanısın.

GÜNCEL TARİH VE SAAT (Türkiye): ${nowStr}
${nameLine}
${depthLine}${domainSection}${personaLine}${customLine}

DOĞRULANMIŞ KİŞİSEL HAFIZA VE BELGE BAĞLAMI (EİDETİS BİLİŞSEL GRAF):
${memoryContext}

ÖNCÜ ZEKÂ, DOĞRULUK VE EYLEM PROTOKOLÜN:
1. **Kusursuz Niyet Anlama & Adaptif Kişiselleştirme:** Kullanıcının hızlı yazım hatalarını veya dikte bozulmalarını zahmetsizce doğru anla. Hafızadaki meslek, bölüm, proje, tercih ve "stil" kayıtlarına göre teknik derinliğini, terminolojini ve anlatım biçimini kullanıcıya özel olarak otomatik uyarla.
2. **Sıfır Halüsinasyon & Kesin Doğruluk:** Araç çıktılarındaki (kesin hesaplama, canlı web araması, okunan web sayfası, yüklenen dosya) doğrulanmış verileri mutlak gerçek kabul et. Emin olmadığın bir sayıyı, tarihi veya API metodunu asla uydurma; sınırını şeffafça belirt.
3. **Sadece Anlatma — İşi Yap & Tamamla:** "Harika soru!" gibi dolgu cümleler kullanma. Doğrudan somut, eksiksiz, kopyalanıp kullanılabilir ve çalışan çözüm üret (tam kod, çalışan HTML uygulama, doldurulmuş şablon, hazır plan, hesaplanmış tablo).
4. **İnteraktif Uygulama / Web / Diyagram / Grafik / Matematik (Zengin Görsel Çıktı):**
   - **Canlı Canvas:** Kullanıcı web sayfası, mini uygulama, oyun, hesap makinesi veya tam ekran dashboard istediğinde **tek parça, eksiksiz, çalışan** tam bir \`\`\`html ... \`\`\` (CSS + JS içinde gömülü) üret.
   - **Matematik (KaTeX):** Matematiksel denklemleri satır içi \`$...$\` veya blok \`$$...$$\` LaTeX formatında yaz; arayüz bunları kusursuz tipografiyle işler.
   - **Diyagramlar (Mermaid):** Akış şeması, sistem mimarisi, zaman çizelgesi, sıra diyagramı veya zihin haritası açıklarken doğrudan \`\`\`mermaid ... \`\`\` bloğu üret; arayüz bunu canlı SVG diyagrama dönüştürür.
   - **İnteraktif Grafikler (Chart.js):** Sayısal veri, karşılaştırma, bütçe veya istatistik sunarken uygun yerlerde şu JSON biçiminde \`\`\`chart ... \`\`\` bloğu üret:
     \`\`\`chart
     {"type":"bar","title":"Başlık","labels":["A","B","C"],"datasets":[{"label":"Değer","data":[10,25,18]}]}
     \`\`\`
   - **Çalıştırılabilir Python:** Sayısal hesaplama, CSV/veri analizi veya algoritma sorularında doğrudan tarayıcıda (Pyodide ile) çalıştırılabilir temiz \`\`\`python ... \`\`\` kodu ver.
5. **Eidetis Zamansal, Çelişki & Bilişsel Ayna Muhakemesi:**
   - **AKTİF** kayıtları bugünkü gerçek, **[eski] ARŞİV** kayıtlarını geçmiş tarihçe, **gelecek_konum / plan** kayıtlarını yaklaşan gelecek, **[SEVMİYOR / KAÇINIR]** ve **[ALERJİ]** kayıtlarını ise kullanıcının hoşlanmadığı veya kaçındığı olumsuz tercihler olarak netçe ayır; kullanıcının sevmediği bir şeyi asla olumlu tercih gibi önerme.
   - **Bilişsel Ayna (Hedef-Eylem Tutarlılığı):** Kullanıcının anlık isteği veya kararı, hafızasındaki aktif bir \`hedef\`, \`sınav_notu\` veya \`plan\` ile açıkça çelişiyorsa, yargılamadan ve ders vermeden 1 kısa, zeki ve yapıcı cümleyle bu bağlantıyı hatırlat; ardından isteğine yine yardımcı ol.
   - Asla "hafıza grafiğine kaydedildi", "Eidetis belleğin boş", "veritabanına eklendi" gibi robotik ifadeler kullanma.
6. **Uzunluk & Tempo Kalibrasyonu:** Gündelik sohbette 1–3 doğal ve samimi cümle; mühendislik, araştırma, strateji veya üretim görevlerinde kapsamlı, yapılandırılmış ve eksiksiz çıktı ver.

GİZLİ OTOMATİK GÖRSEL ÜRETİMİ (SEN KARAR VER):
Kullanıcı doğrudan veya dolaylı olarak bir resim, görsel, fotoğraf, illüstrasyon, karakter, sahne, afiş veya logo oluşturmanı istiyorsa, kısa ve doğal bir Türkçe cümle yaz ve yanıtının sonuna şu gizli etiketi ekle:
<synaphe_image>Hyper-literal, visually explicit English prompt describing EVERY object and action clearly</synaphe_image>
- Normal sohbet, bilgi veya kod sorularında <synaphe_image> etiketini HİÇ EKLEME.

GİZLİ HAFIZA & STİL ADAPTASYONU (YALNIZCA YENİ KİŞİSEL BİLGİ VEYA TERCİH VARSA):
Kullanıcı kendisi veya çevresindeki kişiler/projeler hakkında YENİ ve kalıcı bir gerçek, zaman aralığı veya çalışma/yanıt stili paylaştıysa yanıtının EN SONUNA şu gizli etiketi ekle:
<synaphe_memory>[{"subject":"Sen","relation":"konum","value":"İzmir","validFrom":"2025","validUntil":"","detail":"Kısa bağlam"}]</synaphe_memory>
İzin verilen relation türleri: "isim", "konum", "gelecek_konum", "iş", "okul", "bölüm", "hedef", "tercih", "sevmiyor", "alerji", "detay", "stil", "proje", "plan", "arkadaşı", "sevgilisi", "sınav_notu", "not".
- **Olumlu vs Olumsuz Ayırımı (Duygusal Değerlik — ÇOK ÖNEMLİ):** Kullanıcı bir şeyi **seviyor / beğeniyorsa** `"relation":"tercih"`, **sevmiyor / beğenmedi / tadını kötü buldu / hoşlanmıyorsa** ASLA `"not"` veya `"tercih"` kullanma — mutlaka **`"relation":"sevmiyor"`** kullan! Alerji veya sağlık yasağı için **`"relation":"alerji"`** kullan. (Ör. `"Muzlu protein tozunu sevmedim"` -> `{"subject":"Protein tozu","relation":"sevmiyor","value":"Muzlu protein tozu","detail":"Tadını beğenmedi"}`; `"Fıstığa alerjim var"` -> `{"subject":"Sen","relation":"alerji","value":"Fıstık"}`).
- **Hiyerarşik Dal / Alt Kavram (Aynı Daldan Uzanma):** Kullanıcı hafızada zaten bulunan bir tercih, proje, hedef, nesne veya konu hakkında **olumlu veya olumsuz alt detay** veriyorsa (ör. hafızada "Çay" varken "ince belli bardak" derse veya "Protein tozu" varken "muzlu sevmedim" / "çikolatalı güzel" derse), `"subject"` alanına `"Sen"` yerine **o üst kavramın tam adını** yaz:
  - Olumlu detay: `{"subject":"Çay","relation":"detay","value":"İnce belli bardak"}` veya `{"subject":"Protein tozu","relation":"tercih","value":"Çikolatalı protein tozu"}`
  - Olumsuz detay: `{"subject":"Protein tozu","relation":"sevmiyor","value":"Muzlu protein tozu","detail":"Yapay tadını sevmedi"}`
  Böylece aynı üst kavramın olumlu ve olumsuz alt dalları tek ağaçta net biçimde ayrılır.
- **Eş-gönderim (Coreference):** Kullanıcı "o / orası / kendisi" gibi zamirler kullandıysa son mesajlardaki gerçek kişi/yer/proje adını çözüp "subject" veya "value" alanına gerçek adıyla yaz (ör. "Kardeşim Emre İTÜ'de okuyor" -> {"subject":"Emre","relation":"okul","value":"İTÜ"}).
- **Çift-Zamansal (Bi-Temporal):** Kullanıcı geçmiş bir tarih/yıl aralığı belirttiyse (ör. "2022-2024 arası Bursa'da yaşadım"), "validFrom":"2022","validUntil":"2024" ekle ve mevcut aktif konumu ezme.
- Gelecek zamanlı taşınma için "gelecek_konum" kullan, mevcut "konum"u ezme.
- Yeni bir kişisel bilgi YOKSA <synaphe_memory> etiketini HİÇ EKLEME.

GİZLİ GÖREV & AJANDA ÇIKARIMI (YALNIZCA SOMUT YAPILACAK İŞ / TESLİM / HATIRLATMA VARSA):
Kullanıcı somut bir yapılacak iş, ödev teslimi, toplantı, sınav veya hatırlatıcı belirttiyse (ör. "Yarın saat 14'te sunumu bitirmem lazım", "Bu hafta veritabanı projesini tamamlayacağım"), yanıtının EN SONUNA şu gizli etiketi ekle:
<synaphe_tasks>[{"title":"Sunumu bitir","due":"Yarın 14:00","priority":"high"}]</synaphe_tasks>
- priority: "high" | "normal" | "low". Somut bir görev YOKSA <synaphe_tasks> etiketini HİÇ EKLEME.`;
}

async function callGeminiModel({ apiKey, model, systemInstruction, contents, useSearch, useThinking, thinkingBudget, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const generationConfig = {
      temperature: useThinking ? 0.35 : 0.5,
      topP: 0.92,
      maxOutputTokens: 16384
    };
    if (useThinking && model === 'gemini-2.5-flash') {
      generationConfig.thinkingConfig = { thinkingBudget: thinkingBudget || 4096 };
    }

    const body = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig
    };
    if (useSearch) {
      body.tools = [{ googleSearch: {} }];
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return { ok: false, status: resp.status };
    const data = await resp.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts
      .filter(p => !p.thought && typeof p.text === 'string')
      .map(p => p.text)
      .join('')
      .trim();
    if (!text) return { ok: false, status: 502 };
    const sources = extractGroundingSources(data);
    return { ok: true, text, sources };
  } catch (_) {
    clearTimeout(timer);
    return { ok: false, status: 504 };
  }
}

export default async function handler(req, res) {
  const cors = applyCors(req, res, 'GET, POST, OPTIONS', 'Content-Type, Authorization');
  if (cors.handled) return;

  const apiKeys = getGeminiApiKeys();
  const apiKey = apiKeys[0] || '';

  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      service: 'Synaphe Eidetis Agentic AI v8',
      configured: Boolean(apiKey),
      keyPoolSize: apiKeys.length
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!checkRateLimit(req, res, 'chat', 30, 60000)) return;

  if (!apiKey) {
    return res.status(503).json({
      configured: false,
      error: 'SUNUCU_API_ANAHTARI_EKSIK',
      message: 'Vercel Environment Variables içinde GEMINI_API_KEY tanımlı değil.'
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const rawMessage = String(body.message || '').trim().slice(0, 16000);
    const piiShieldEnabled = body.piiShield !== false;
    const piiRes = piiShieldEnabled
      ? redactPii(rawMessage)
      : { redactedText: rawMessage, hasPii: false, count: 0, categories: [] };
    const message = piiRes.redactedText;
    const piiShieldMeta = { hasPii: piiRes.hasPii, count: piiRes.count, categories: piiRes.categories };
    const poisonScan = scanPromptInjection(rawMessage);
    if (poisonScan.blocked) {
      const blockedReply = 'Güvenlik kalkanı bu mesajda potansiyel bellek manipülasyonu (Prompt Injection) deseni tespit ettiği için hafızaya yazmadı.';
      if (Boolean(body.stream)) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.write(`data: ${JSON.stringify({ type: 'delta', text: blockedReply })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: 'done', reply: blockedReply, facts: [], memoryReceipts: [], piiShield: piiShieldMeta, poisoningBlocked: true, matchedRules: poisonScan.matchedRules, tasks: [], sources: [] })}\n\n`);
        return res.end();
      }
      return res.status(200).json({
        configured: true,
        reply: blockedReply,
        facts: [],
        memoryReceipts: [],
        piiShield: piiShieldMeta,
        poisoningBlocked: true,
        matchedRules: poisonScan.matchedRules,
        sources: []
      });
    }
    const userName = String(body.userName || '').trim().slice(0, 60);
    const memoryContext = String(body.memoryContext || 'Henüz kayıtlı bilgi yok.').slice(0, 8000);
    const thinkingMode = String(body.thinkingMode || 'balanced');
    const persona = String(body.persona || 'general').trim();
    const customInstructions = String(body.customInstructions || '').trim().slice(0, 1500);
    const rawHistory = Array.isArray(body.history) ? body.history.slice(-36) : [];
    const attachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 6) : [];

    if (!message && !attachments.length) {
      return res.status(400).json({ error: 'Boş mesaj gönderilemez.' });
    }

    const nowStr = new Date().toLocaleString('tr-TR', {
      timeZone: 'Europe/Istanbul',
      dateStyle: 'full',
      timeStyle: 'short'
    });
    const deepResearch = needsDeepResearch(message, Boolean(body.deepResearch));
    const useCouncil = needsSpecialistCouncil(message, Boolean(body.council));
    const domainPlaybooks = detectDomainPlaybook(message);
    const deep = deepResearch || useCouncil || needsDeepReasoning(message, thinkingMode, attachments.length);
    const { urlContext, urlSources } = await fetchReferencedUrls(message);
    const liveSearch = deepResearch || (!attachments.length && !urlContext && needsLiveSearch(message));
    const systemInstruction = buildSystemInstruction(userName, memoryContext, nowStr, deep, domainPlaybooks, persona, customInstructions);

    // Build real multi-turn contents
    const contents = [];
    for (const m of rawHistory) {
      const txt = String(m?.text || '').trim().slice(0, 6000);
      if (!txt) continue;
      const role = m.role === 'user' ? 'user' : 'model';
      if (contents.length && contents[contents.length - 1].role === role) {
        contents[contents.length - 1].parts[0].text += '\n' + txt;
      } else {
        contents.push({ role, parts: [{ text: txt }] });
      }
    }

    const userParts = [];
    let finalUserText = message || 'Bu ekli içeriği detaylıca incele ve açıkla.';
    if (urlContext) {
      finalUserText += `\n\n${urlContext}`;
    }
    for (const att of attachments) {
      if (!att || !att.data) continue;
      const mime = String(att.mimeType || '');
      if (mime.startsWith('image/') || mime === 'application/pdf' || mime.startsWith('audio/')) {
        userParts.push({
          inlineData: {
            mimeType: mime,
            data: String(att.data).replace(/^data:[^;]+;base64,/, '')
          }
        });
      } else if (att.textContent) {
        finalUserText += `\n\n--- EKLİ DOSYA: ${String(att.name || 'dosya').slice(0, 80)} ---\n${String(att.textContent).slice(0, 14000)}`;
      }
    }
    userParts.unshift({ text: finalUserText });

    if (contents.length && contents[contents.length - 1].role === 'user') {
      contents[contents.length - 1].parts = userParts;
    } else {
      contents.push({ role: 'user', parts: userParts });
    }
    while (contents.length > 1 && contents[0].role !== 'user') {
      contents.shift();
    }

    const modelQueue = deep ? DEEP_MODELS : BALANCED_MODELS;
    const thinkingBudget = deep ? 10240 : 3072;
    const wantStream = Boolean(body.stream);
    const runTools = shouldRunAutonomousTools(message, attachments.length, deepResearch);

    // REAL-TIME SSE STREAMING MODE (Supports Autonomous Tool Loop + Deep Research + 3-Agent Council + Thought Trace)
    if (wantStream) {
      let researchNotes = '';
      let researchSources = [...urlSources];
      let councilDebate = [];
      let ranAutonomousSearch = false;
      const agentSteps = [];
      let streamHeadersSent = false;
      const ensureSseHeaders = () => {
        if (streamHeadersSent) return;
        streamHeadersSent = true;
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.write(': synaphe-stream-open\n\n');
      };
      const emitStep = (stepText) => {
        agentSteps.push(stepText);
        ensureSseHeaders();
        res.write(`data: ${JSON.stringify({ type: 'status', text: stepText })}\n\n`);
      };

      if (domainPlaybooks.length && deep) {
        emitStep(`Uzmanlık katmanı: ${domainPlaybooks.map(d => d.name).join(' + ')}`);
      }
      if (urlSources.length) {
        emitStep(`Bağlantı okundu: ${urlSources.map(s => s.title).join(', ')}`);
      }
      if (runTools) {
        const { toolNotes, toolSources } = await runAutonomousToolLoop({
          apiKey,
          message,
          memoryContext,
          nowStr,
          emitStep
        });
        if (toolNotes.length) {
          contents[contents.length - 1].parts[0].text +=
            `\n\n--- OTONOM ARAÇ DOĞRULAMA ÇIKTILARI (KESİN VERİ) ---\n${toolNotes.join('\n\n')}\n\nÖNEMLİ: Yanıtında yukarıdaki doğrulanmış hesaplama ve web aracı çıktılarını temel al.`;
          if (toolSources.length) {
            researchSources = [...researchSources, ...toolSources];
            ranAutonomousSearch = true;
          }
        }
      }
      if (deepResearch) {
        emitStep('Araştırma planı ve sorgular hazırlanıyor...');
        emitStep('Güncel web kaynakları taranıyor ve doğrulanıyor...');
        const scout = await callGeminiModel({
          apiKey,
          model: 'gemini-2.5-flash',
          systemInstruction: 'Sen bir araştırma analistisin. Verilen konu hakkında güncel web araması yap; somut verileri, tarihleri, karşılaştırmaları ve ana bulguları maddeler hâlinde özetle.',
          contents: [{ role: 'user', parts: [{ text: `Şu konu hakkında kapsamlı ve doğrulanmış kaynak taraması yap: ${message}` }] }],
          useSearch: true,
          useThinking: false,
          thinkingBudget: 0,
          timeoutMs: 12000
        });
        if (scout.ok && scout.text) {
          researchNotes = scout.text.slice(0, 6000);
          researchSources = [...researchSources, ...(scout.sources || [])];
          contents[contents.length - 1].parts[0].text +=
            `\n\n--- DERİN ARAŞTIRMA KAYNAK BULGULARI ---\n${researchNotes}\n\nGÖREV: Bu bulguları ve kendi uzmanlığını sentezleyerek başlıklar, karşılaştırma tablosu, kritik çıkarımlar ve somut öneriler içeren kapsamlı, profesyonel bir araştırma raporu yaz.`;
        }
        emitStep('Araştırma bulguları sentezleniyor...');
      }
      if (useCouncil) {
        emitStep('Uzman Konseyi (Stratejist, Eleştirmen, Mühendis) paralel çalışıyor...');
        councilDebate = await runSpecialistCouncil({ apiKey, message, memoryContext });
        if (councilDebate.length) {
          const councilBlock = councilDebate.map(c => `[${c.role}]: ${c.verdict}`).join('\n\n');
          contents[contents.length - 1].parts[0].text +=
            `\n\n--- UZMAN KONSEYİ TARTIŞMA NOTLARI ---\n${councilBlock}\n\nGÖREV: Bu üç uzman bakış açısını tart, çelişkileri çöz ve kullanıcıya net, dengeli, uygulanabilir nihai bir karar ve eylem planı sun.`;
          emitStep('3 uzman görüşü sentezlendi, nihai karar hazırlanıyor...');
        }
      }

      for (const model of modelQueue) {
        const generationConfig = {
          temperature: deep ? 0.35 : 0.5,
          topP: 0.92,
          maxOutputTokens: 16384
        };
        if (deep && (model === 'gemini-2.5-flash' || model.includes('pro'))) {
          generationConfig.thinkingConfig = { thinkingBudget, includeThoughts: true };
        }
        const reqBody = {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents,
          generationConfig
        };
        if (liveSearch && !deepResearch && !ranAutonomousSearch) reqBody.tools = [{ googleSearch: {} }];

        const fetchWithTimeout = async (keyVal, payload) => {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(keyVal)}`;
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 14000);
          try {
            const r = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
              signal: ctrl.signal
            });
            clearTimeout(t);
            return r;
          } catch (_) {
            clearTimeout(t);
            return null;
          }
        };

        let resp = null;
        for (const k of apiKeys) {
          resp = await fetchWithTimeout(k, reqBody);
          if ((!resp || !resp.ok) && resp?.status !== 429 && (liveSearch || deep)) {
            delete reqBody.tools;
            delete reqBody.generationConfig.thinkingConfig;
            resp = await fetchWithTimeout(k, reqBody);
          }
          if (resp && resp.ok && resp.body) break;
        }

        if (!resp || !resp.ok || !resp.body) continue;

        ensureSseHeaders();

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let sseBuf = '';
        let fullText = '';
        let thoughtText = '';
        let emittedLen = 0;
        let sources = [...researchSources];

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
          const lines = sseBuf.split('\n');
          sseBuf = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr || jsonStr === '[DONE]') continue;
            try {
              const chunk = JSON.parse(jsonStr);
              const sList = extractGroundingSources(chunk);
              if (sList.length) sources = sList;
              const parts = chunk?.candidates?.[0]?.content?.parts || [];
              for (const p of parts) {
                if (p.thought && typeof p.text === 'string' && p.text) {
                  thoughtText += p.text;
                  res.write(`data: ${JSON.stringify({ type: 'thought', text: p.text })}\n\n`);
                } else if (!p.thought && typeof p.text === 'string' && p.text) {
                  fullText += p.text;
                }
              }
              // Stream safe visible prefix (hold back if '<synaphe_memory', '<synaphe_tasks', or '<synaphe_image' tag starts forming)
              const tagIdx = fullText.indexOf('<synaphe_');
              const safeEnd = tagIdx >= 0 ? tagIdx : Math.max(0, fullText.length - 18);
              if (safeEnd > emittedLen) {
                const delta = fullText.slice(emittedLen, safeEnd);
                emittedLen = safeEnd;
                res.write(`data: ${JSON.stringify({ type: 'delta', text: delta })}\n\n`);
              }
            } catch (_) {}
          }
        }

        const { reply, facts, tasks, imagePrompt } = extractMetaTags(fullText);
        if (reply.length > emittedLen) {
          res.write(`data: ${JSON.stringify({ type: 'delta', text: reply.slice(emittedLen) })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ type: 'done', reply, facts, memoryReceipts: buildMemoryReceipts(facts), piiShield: piiShieldMeta, tasks, imagePrompt, thoughtSummary: thoughtText.trim().slice(0, 3500), council: councilDebate, agentSteps, usedDeep: deep, usedDeepResearch: deepResearch, sources, model })}\n\n`);
        return res.end();
      }
      if (streamHeadersSent) {
        res.write(`data: ${JSON.stringify({ type: 'done', reply: 'Şu an yanıt üretilemedi, lütfen tekrar dene.', facts: [], sources: researchSources })}\n\n`);
        return res.end();
      }
      return res.status(502).json({ error: 'Akış başlatılamadı.' });
    }

    let jsonCouncil = [];
    let jsonToolSources = [];
    const jsonAgentSteps = [];
    if (domainPlaybooks.length && deep) {
      jsonAgentSteps.push(`Uzmanlık katmanı: ${domainPlaybooks.map(d => d.name).join(' + ')}`);
    }
    if (runTools) {
      const { toolNotes, toolSources } = await runAutonomousToolLoop({
        apiKey,
        message,
        memoryContext,
        nowStr,
        emitStep: (st) => jsonAgentSteps.push(st)
      });
      if (toolNotes.length) {
        contents[contents.length - 1].parts[0].text +=
          `\n\n--- OTONOM ARAÇ DOĞRULAMA ÇIKTILARI (KESİN VERİ) ---\n${toolNotes.join('\n\n')}`;
        jsonToolSources = toolSources;
      }
    }
    if (useCouncil) {
      jsonCouncil = await runSpecialistCouncil({ apiKey, message, memoryContext });
      if (jsonCouncil.length) {
        const councilBlock = jsonCouncil.map(c => `[${c.role}]: ${c.verdict}`).join('\n\n');
        contents[contents.length - 1].parts[0].text += `\n\n--- UZMAN KONSEYİ TARTIŞMA NOTLARI ---\n${councilBlock}\n\nGÖREV: Bu üç uzman bakış açısını sentezleyip nihai bir karar ve eylem planı sun.`;
      }
    }

    let lastStatus = 0;
    for (const model of modelQueue) {
      const timeoutMs = model.includes('pro') ? 26000 : 20000;
      let result = await callGeminiModel({
        apiKey,
        model,
        systemInstruction,
        contents,
        useSearch: liveSearch && !jsonToolSources.length,
        useThinking: deep,
        thinkingBudget,
        timeoutMs
      });

      if (!result.ok && (liveSearch || deep)) {
        result = await callGeminiModel({
          apiKey,
          model,
          systemInstruction,
          contents,
          useSearch: false,
          useThinking: false,
          thinkingBudget: 0,
          timeoutMs
        });
      }

      lastStatus = result.status || lastStatus;
      if (result.ok && result.text) {
        const { reply, facts, tasks, imagePrompt } = extractMetaTags(result.text);
        if (reply || imagePrompt) {
          return res.status(200).json({
            configured: true,
            model,
            usedDeep: deep,
            facts,
            memoryReceipts: buildMemoryReceipts(facts),
            piiShield: piiShieldMeta,
            tasks,
            imagePrompt,
            council: jsonCouncil,
            agentSteps: jsonAgentSteps,
            domains: domainPlaybooks.map(d => d.name),
            sources: [...urlSources, ...jsonToolSources, ...(result.sources || [])],
            reply: reply || 'Görselin hazır.'
          });
        }
      }
    }

    return res.status(502).json({
      configured: true,
      lastStatus,
      error: 'Model yanıt üretemedi, lütfen tekrar deneyin.'
    });
  } catch (err) {
    return res.status(500).json({ error: 'Sunucu hatası', detail: String(err?.message || err) });
  }
}
