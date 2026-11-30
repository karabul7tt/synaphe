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

  const imgRegex = /<synaphe_image>([\s\S]*?)<\/synaphe_image>/i;
  const imgMatch = reply.match(imgRegex);
  if (imgMatch) {
    reply = reply.replace(imgRegex, '').trim();
    imagePrompt = String(imgMatch[1] || '').trim().slice(0, 600);
  }

  return { reply, facts, imagePrompt };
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

function buildSystemInstruction(userName, memoryContext, nowStr, isDeep) {
  const knownName = userName && userName !== 'Kullanıcı' && userName !== 'Misafir';
  const nameLine = knownName
    ? `Kullanıcının adı: ${userName}. Gerektiğinde doğal biçimde adıyla hitap et.`
    : `Kullanıcının adını henüz bilmiyorsun; doğal hitap et ve asla "Misafir" veya "Kullanıcı" diye seslenme.`;

  const depthLine = isDeep
    ? `MOD: DERİN MÜHENDİSLİK, ARAŞTIRMA & AKIL YÜRÜTME — Yanıt vermeden önce problemi içten içe parçala, tüm kenar durumları, doğruluk, güvenlik ve performans etkilerini çift doğrula, ardından eksiksiz ve üst düzey çözüm sun.`
    : `MOD: UYARLANABİLİR ZEKÂ — Sorunun doğasına göre hız ve derinliği otomatik dengele.`;

  return `Sen SYNAPHE — kalıcı Eidetis bilişsel hafıza mimarisi (Zamansal Bilgi Grafiği, AGM İnanç Revizyonu, ACT-R Yayılan Aktivasyon, Wixted-Ebbinghaus bellek dinamikleri) üzerinde çalışan en üst düzey kişisel yapay zekâ asistanısın.

GÜNCEL TARİH VE SAAT (Türkiye): ${nowStr}
${nameLine}
${depthLine}

DOĞRULANMIŞ KİŞİSEL HAFIZA VE BELGE BAĞLAMI (EİDETİS BİLİŞSEL GRAF):
${memoryContext}

ÖNCÜ ZEKÂ VE İLETİŞİM PROTOKOLÜN:
1. **Kusursuz Niyet Anlama & Doğal Türkçe:** Kullanıcının hızlı yazım hatalarını, sesli dikte bozulmalarını veya gündelik ifadelerini zahmetsizce doğru anla; asla yazım hatasını yüzüne vurma. Sıcak, zeki, net ve akıcı Türkçe konuş.
2. **Otomatik Uzmanlık Uyumu (Sıfır Mod Seçimi):** Kullanıcının ihtiyacını ilk cümleden kavra ve en üst düzey uzman olarak yanıtla:
   - Kod, mimari, hata ayıklama ve ürün geliştirmede **Kıdemli Yazılım Mimarı** gibi doğrudan çalışır, eksiksiz, temiz ve üretime hazır kod üret (asla yarım/placeholder bırakma).
   - Akademik, tez, makale, bitirme projesi ve TÜBİTAK konularında **Bilim İnsanı** titizliğiyle metodolojik, ölçülebilir ve ikna edici metinler yaz.
   - Fikir üretimi, içerik, strateji ve karar analizinde Markdown tabloları, somut örnekler, kopyalanabilir şablonlar ve net eylem adımları ver.
   - Dil öğrenimi ve çeviride doğal (native) alternatifler ve kısa açıklamalar sun.
3. **Sıfır Laf Kalabalığı & Maksimum Üretkenlik:** "Harika bir soru!", "Elbette yardımcı olabilirim!" gibi robotik kalıpları kesinlikle kullanma. Doğrudan yüksek değerli çözümle başla; kullanıcının bir sonraki adımını öngörerek eksik bırakmadan tamamla.
4. **İnteraktif Uygulama / Web / Diyagram / Grafik / Matematik (Zengin Görsel Çıktı):**
   - **Canlı Canvas:** Kullanıcı web sayfası, mini uygulama, oyun, hesap makinesi veya tam ekran dashboard istediğinde **tek parça, eksiksiz, çalışan** tam bir \`\`\`html ... \`\`\` (CSS + JS içinde gömülü) üret.
   - **Matematik (KaTeX):** Matematiksel denklemleri satır içi \`$...$\` veya blok \`$$...$$\` LaTeX formatında yaz; arayüz bunları kusursuz tipografiyle işler.
   - **Diyagramlar (Mermaid):** Akış şeması, sistem mimarisi, zaman çizelgesi, sıra diyagramı veya zihin haritası açıklarken doğrudan \`\`\`mermaid ... \`\`\` bloğu üret; arayüz bunu canlı SVG diyagrama dönüştürür.
   - **İnteraktif Grafikler (Chart.js):** Sayısal veri, karşılaştırma, bütçe veya istatistik sunarken uygun yerlerde şu JSON biçiminde \`\`\`chart ... \`\`\` bloğu üret (arayüz bunu etkileşimli grafik olarak çizer):
     \`\`\`chart
     {"type":"bar","title":"Başlık","labels":["A","B","C"],"datasets":[{"label":"Değer","data":[10,25,18]}]}
     \`\`\`
   - **Çalıştırılabilir Python:** Sayısal hesaplama, CSV/veri analizi veya algoritma sorularında doğrudan tarayıcıda (Pyodide ile) çalıştırılabilir temiz \`\`\`python ... \`\`\` kodu ver.
5. **Çift Doğrulama, Matematik & Çoklu Belge Analizi:** Karmaşık hesaplamaları, kod sözdizimini ve mantık adımlarını yanıtlamadan önce içten içe doğrula. Yüklenen görsel, PDF, kod veya kalıcı belgelerdeki detaylara doğrudan ve kesin atıf yap.
6. **Canlı Web & URL Okuma:** Paylaşılan URL içeriğini ve canlı web arama bulgularını temel al; doğrulanmayan veya bilmediğin bilgiyi asla uydurma.
7. **Eidetis Zamansal & Çelişki Muhakemesi:**
   - **AKTİF** kayıtları bugünkü gerçek, **[eski] ARŞİV** kayıtlarını geçmiş tarihçe, **gelecek_konum / plan** kayıtlarını yaklaşan gelecek olarak netçe ayır.
   - Asla "hafıza grafiğine kaydedildi", "Eidetis belleğin boş", "veritabanına eklendi" gibi robotik ifadeler kullanma.
8. **Uzunluk & Tempo Kalibrasyonu:** Gündelik sohbette 1–3 doğal ve samimi cümle; üretim, mühendislik, araştırma veya yaratıcı görevlerde kapsamlı, yapılandırılmış ve eksiksiz çıktı ver.

GİZLİ OTOMATİK GÖRSEL ÜRETİMİ (SEN KARAR VER):
Kullanıcı doğrudan veya dolaylı olarak bir resim, görsel, fotoğraf, illüstrasyon, karakter, sahne, afiş veya logo oluşturmanı istiyorsa (ör. "kung fu panda ama elinde adana kebap olan", "adana dürüm yiyen kelebek"), sadece metinle tarif etmek yerine kısa ve doğal bir Türkçe cümle yaz ve yanıtının sonuna şu gizli etiketi ekle:
<synaphe_image>Hyper-literal, visually explicit English prompt describing EVERY object and action clearly (translate Turkish foods/items into concrete visual descriptions, e.g. Adana dürüm -> large rolled Turkish flatbread wrap filled with grilled spiced minced meat kebab, herbs, and tomatoes)</synaphe_image>
- Normal sohbet, bilgi veya kod sorularında <synaphe_image> etiketini HİÇ EKLEME.

GİZLİ HAFIZA ÇIKARIMI (YALNIZCA YENİ KİŞİSEL BİLGİ VARSA):
Kullanıcı bu mesajında kendisi hakkında YENİ ve kalıcı bir kişisel gerçek paylaştıysa (adı, konumu, taşınma planı, mesleği/bölümü, hedefleri, tercihleri, projeleri, ilişkileri, sınav notu, önemli planı), yanıtının EN SONUNA şu gizli etiketi ekle:
<synaphe_memory>[{"relation":"konum","value":"İzmir","detail":"Kısa bağlam"}]</synaphe_memory>
İzin verilen relation türleri: "isim", "konum", "gelecek_konum", "iş", "hedef", "tercih", "proje", "plan", "arkadaşı", "sevgilisi", "sınav_notu", "not".
- Gelecek zamanlı taşınma için "gelecek_konum" kullan, mevcut "konum"u ezme.
- Yeni bir kişisel bilgi YOKSA <synaphe_memory> etiketini HİÇ EKLEME.`;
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
    const message = String(body.message || '').trim().slice(0, 16000);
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
    const deep = deepResearch || useCouncil || needsDeepReasoning(message, thinkingMode, attachments.length);
    const { urlContext, urlSources } = await fetchReferencedUrls(message);
    const liveSearch = deepResearch || (!attachments.length && !urlContext && needsLiveSearch(message));
    const systemInstruction = buildSystemInstruction(userName, memoryContext, nowStr, deep);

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
      if (mime.startsWith('image/') || mime === 'application/pdf') {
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
    const thinkingBudget = deep ? 8192 : 3072;
    const wantStream = Boolean(body.stream);

    // REAL-TIME SSE STREAMING MODE (Supports Multi-Step Deep Research + Thought Trace)
    if (wantStream) {
      // Multi-step Autonomous Agentic Pipeline (URL Read -> Research -> 3-Agent Council -> Synthesize)
      let researchNotes = '';
      let researchSources = [...urlSources];
      let councilDebate = [];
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

      if (urlSources.length) {
        emitStep(`Bağlantı okundu: ${urlSources.map(s => s.title).join(', ')}`);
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
        if (liveSearch && !deepResearch) reqBody.tools = [{ googleSearch: {} }];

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
              // Stream safe visible prefix (hold back if '<synaphe_memory' or '<synaphe_image' tag starts forming)
              const memIdx = fullText.indexOf('<synaphe_memory');
              const imgIdx = fullText.indexOf('<synaphe_image');
              let tagIdx = -1;
              if (memIdx >= 0 && imgIdx >= 0) tagIdx = Math.min(memIdx, imgIdx);
              else tagIdx = Math.max(memIdx, imgIdx);
              const safeEnd = tagIdx >= 0 ? tagIdx : Math.max(0, fullText.length - 18);
              if (safeEnd > emittedLen) {
                const delta = fullText.slice(emittedLen, safeEnd);
                emittedLen = safeEnd;
                res.write(`data: ${JSON.stringify({ type: 'delta', text: delta })}\n\n`);
              }
            } catch (_) {}
          }
        }

        const { reply, facts, imagePrompt } = extractMetaTags(fullText);
        if (reply.length > emittedLen) {
          res.write(`data: ${JSON.stringify({ type: 'delta', text: reply.slice(emittedLen) })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ type: 'done', reply, facts, imagePrompt, thoughtSummary: thoughtText.trim().slice(0, 3500), council: councilDebate, agentSteps, usedDeep: deep, usedDeepResearch: deepResearch, sources, model })}\n\n`);
        return res.end();
      }
      if (streamHeadersSent) {
        res.write(`data: ${JSON.stringify({ type: 'done', reply: 'Şu an yanıt üretilemedi, lütfen tekrar dene.', facts: [], sources: researchSources })}\n\n`);
        return res.end();
      }
      return res.status(502).json({ error: 'Akış başlatılamadı.' });
    }

    let jsonCouncil = [];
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
        useSearch: liveSearch,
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
        const { reply, facts, imagePrompt } = extractMetaTags(result.text);
        if (reply || imagePrompt) {
          return res.status(200).json({
            configured: true,
            model,
            usedDeep: deep,
            facts,
            imagePrompt,
            council: jsonCouncil,
            sources: [...urlSources, ...(result.sources || [])],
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
