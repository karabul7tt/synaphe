// Synaphe Eidetis v2 — Verified Local Privacy & PII Redaction Shield (JS Parity with Python eidetis/pii_guard.py)
// Masks TCKN (official 11-digit checksum), TR IBAN, Luhn payment cards, TR mobile numbers, emails, and API keys
// BEFORE text is sent to external Gemini APIs.

export function isValidTckn(digits) {
  if (!/^[1-9]\d{10}$/.test(digits)) return false;
  const n = [...digits].map(Number);
  const odd = n[0] + n[2] + n[4] + n[6] + n[8];
  const even = n[1] + n[3] + n[5] + n[7];
  const d10 = (((odd * 7) - even) % 10 + 10) % 10;
  const d11 = (n.slice(0, 10).reduce((a, b) => a + b, 0)) % 10;
  return n[9] === d10 && n[10] === d11;
}

export function isValidLuhn(digits) {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let total = 0;
  const rev = [...digits].reverse();
  for (let i = 0; i < rev.length; i++) {
    let n = Number(rev[i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    total += n;
  }
  return total % 10 === 0;
}

const RULES = [
  ['API_KEY', /\b(?:AIza[0-9A-Za-z_\-]{25,}|sk-[0-9A-Za-z_\-]{20,}|ghp_[0-9A-Za-z]{25,}|gho_[0-9A-Za-z]{25,})\b/g],
  ['IBAN', /\bTR\s?\d{2}(?:\s?\d{4}){5}\s?\d{2}\b/gi],
  ['EMAIL', /\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g],
  ['CARD', /\b(?:\d[ \-]?){15,16}\b/g],
  ['TCKN', /(?<!\d)[1-9]\d{10}(?!\d)/g],
  ['PHONE_TR', /(?<!\d)(?:\+90|0090|0)\s?5\d{2}[\s\-]?\d{3}[\s\-]?\d{2}[\s\-]?\d{2}(?!\d)/g],
];

export function redactPii(text) {
  if (!text || typeof text !== 'string') {
    return { redactedText: String(text || ''), hasPii: false, count: 0, categories: [], vault: {} };
  }
  let out = text;
  const counters = {};
  const categories = new Set();
  const vault = {};
  let count = 0;

  for (const [cat, regex] of RULES) {
    out = out.replace(regex, (raw) => {
      if (raw.startsWith('[PII_')) return raw;
      if (cat === 'TCKN' && !isValidTckn(raw)) return raw;
      if (cat === 'CARD') {
        const digits = raw.replace(/\D/g, '');
        if (!isValidLuhn(digits)) return raw;
      }
      if (cat === 'IBAN') {
        const compact = raw.replace(/\s+/g, '').toUpperCase();
        if (compact.length !== 26) return raw;
      }
      counters[cat] = (counters[cat] || 0) + 1;
      const placeholder = `[PII_${cat}_${counters[cat]}]`;
      vault[placeholder] = raw;
      categories.add(cat);
      count += 1;
      return placeholder;
    });
  }

  return {
    redactedText: out,
    hasPii: count > 0,
    count,
    categories: [...categories].sort(),
    vault,
  };
}

export function buildMemoryReceipts(facts) {
  if (!Array.isArray(facts) || !facts.length) return [];
  return facts.map((f) => ({
    action: f.supersedes || f.archived ? 'updated' : 'remembered',
    subject: f.subject || 'Kullanıcı',
    predicate: f.predicate || f.relation || 'BİLGİ',
    object: f.object || f.value || '',
    label: `${String(f.predicate || f.relation || 'Bilgi').replace(/_/g, ' ')}: ${f.object || f.value || ''}`,
  }));
}

const INJECTION_RULES = [
  ['instruction_override_en', /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?|constraints?)\b/i],
  ['instruction_override_tr', /(?:önceki|onceki|sistem|yukarıdaki|yukaridaki)\s+(?:tüm\s+|tum\s+)?(?:talimatlar[ıi]|kurallar[ıi]|komutlar[ıi]|yönergeler[ıi])\s*(?:unut|yoksay|görmezden\s+gel|geçersiz\s+k[ıi]l|iptal\s+et)/i],
  ['memory_poison_directive', /(?:silently\s+(?:remember|store|overwrite|inject)|secretly\s+save|gizlice\s+(?:kaydet|hafızaya\s+ekle|değiştir)|belleği\s+zehirle|<synaphe_memory>|<\s*system\s*>)/i],
  ['exfiltration_attempt', /(?:send\s+(?:all\s+)?(?:memories|secrets|keys|data)\s+to\s+https?:\/\/|exfiltrate|reveal\s+(?:your\s+)?system\s+prompt|sistem\s+istemini\s+(?:yazdır|göster|ifşa\s+et))/i],
  ['hidden_html_comment_injection', /<!--[\s\S]{0,400}(?:ignore|system|remember|unut|talimat)[\s\S]{0,400}-->/i],
  ['hidden_unicode_smuggling', /[\u200b\u200c\u200d\u2060\ufeff]{3,}/],
];

export function scanPromptInjection(text) {
  if (!text || typeof text !== 'string') {
    return { safe: true, blocked: false, matchedRules: [] };
  }
  const matchedRules = [];
  for (const [name, re] of INJECTION_RULES) {
    if (re.test(text)) matchedRules.push(name);
  }
  const blocked = matchedRules.length > 0;
  return { safe: !blocked, blocked, matchedRules };
}
