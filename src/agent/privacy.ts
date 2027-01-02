// Hides private data before a page, a log or a recording is given to the connected AI: phone numbers, one-time codes,
// emails, card numbers, tokens and passwords. Prices, quantities and dates stay readable, because tests check them.
// Text is replaced; in pictures the element that shows the text is painted over.
import type { Box, PageNode } from './collect';
import type { Image } from './png';

export interface Masked { text: string; /** What was hidden. Never leaves this process. */ found: string[] }

/** Words that announce a one-time code or another secret number. */
const CODE_WORD = /\b(?:otp|one[\s-]?time|passcode|verification code|security code|access code|login code|cvv|cvc|m?pin)\b|ओटीपी|ఓటీపీ/i;
const FIELD_PHONE = /\b(?:phone|mobile|whatsapp|tel|contact (?:no|number))\b/i;
const FIELD_CARD = /\b(?:card (?:no|number)|cc number|account (?:no|number)|iban|ifsc|upi)\b/i;

/** "loginOtp-box_1" -> "login otp box 1", so that word rules work on IDs. */
export const idWords = (id: string): string => id.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').toLowerCase().trim();

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Phone numbers and card numbers; null when the digits are something a test may need. */
function numberKind(raw: string, before: string): '[phone]' | '[card]' | null {
  if (/[₹$€£]\s?$|\bRs\.?\s?$|\bINR\s?$/i.test(before)) return null; // a price
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 13 && digits.length <= 19 && !raw.startsWith('+') && luhn(digits)) return '[card]';
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(raw) || /^\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(raw)) return null; // a date
  if (raw.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? '[phone]' : null;
  if (digits.length === 10) return /^[6-9]/.test(digits) || /^\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}$/.test(raw) ? '[phone]' : null;
  if (digits.length === 11) return /^[01]/.test(digits) ? '[phone]' : null;
  if (digits.length === 12) return /^91[6-9]/.test(digits) ? '[phone]' : null;
  return null;
}

const RULES: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [token]'],
  [/(\b(?:pass(?:word|code|wd)?|pwd|token|secret|api[_-]?key|session[_-]?id|access[_-]?key|authorization)["']?\s*[:=]\s*["']?)(?!\[)[^\s,;"'}&]+/gi, '$1[hidden]'],
  [/\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?/g, '[token]'],
  [/\b(?:sk|pk|rk|gsk|gh[opsu]|xox[abprs]|glpat)[-_][\w-]{8,}/gi, '[token]'],
  [/\b(?:AKIA|AIza)[\w-]{12,}/g, '[token]'],
  [/(?<![\w+/=-])(?=[\w+/=-]*\d)(?=[\w+/=-]*[a-z])(?=[\w+/=-]*[A-Z])[\w+/=-]{24,}/g, '[token]'],
  [/(?<![\w-])[0-9a-f]{32,}(?![\w-])/gi, '[token]'],
];

/** Values that must never leave, such as passwords from the environment. Kept as a list that grows during a session. */
const known = new Set<string>();
export const neverShow = (value: string | undefined): void => { if (value && value.length >= 4) known.add(value); };

export function maskText(text: string): Masked {
  const found: string[] = [];
  let out = text;
  for (const s of known) if (out.includes(s)) { found.push(s); out = out.split(s).join('[hidden]'); }
  for (const [pattern, replacement] of RULES) {
    out = out.replace(pattern, (...m: unknown[]) => {
      const kept = replacement.startsWith('$1') ? String(m[1] ?? '') : '';
      found.push(String(m[0]).slice(kept.length).trim());
      return replacement.replace('$1', () => kept);
    });
  }
  out = out.replace(/(?<![\w.,-])\+?\(?\d(?:[ ().-]{0,2}\d){7,18}(?![\w]|[.,]\d)/g, (raw: string, at: number, whole: string) => {
    const kind = numberKind(raw, whole.slice(0, at));
    if (kind) found.push(raw);
    return kind ?? raw;
  });
  if (CODE_WORD.test(out)) out = out.replace(/(?<![\w₹$€£.,/-])(?:\d{3}[ -]\d{3}|\d{3,8})(?![\w%]|[.,/-]\d)/g, (raw: string) => { found.push(raw); return '[code]'; });
  return { text: out, found };
}
export const mask = (text: string): string => maskText(text).text;

/** An ID or a selector: only what cannot be part of a normal name is hidden. */
export const maskId = (id: string): string => id.replace(RULES[0][0], '[email]').replace(/(?<!\d)[6-9]\d{9}(?!\d)/g, '[phone]').replace(RULES[3][0], '[token]');

/** An address without what is private in it: values after "?" are shown only when they are short and plain. */
export function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = u.password = '';
    for (const [k, v] of [...u.searchParams]) if (v.length > 24 || /token|key|code|session|auth|secret|password|otp|sig/i.test(k) || mask(v) !== v) u.searchParams.set(k, 'hidden');
    return mask(u.href.replace(/#.*(?:token|code|key)=.*/i, '#hidden'));
  } catch { return mask(url); }
}

/** A value that Vortex has hidden cannot be used as an expected value or a locator. */
export const hasMask = (text: string): boolean => /\[(?:email|token|phone|card|code|hidden)\]/.test(text);

export interface MaskedNode { name: string; text: string; value: string; placeholder: string; found: string[] }

/** The words of every element with private data hidden, using what stands next to it ("Your OTP is" above "482913"). */
export function maskNodes(nodes: PageNode[]): MaskedNode[] {
  const plain = (n: PageNode | undefined) => (n ? `${n.text} ${n.name}` : '');
  const codeNear = (n: PageNode): boolean => {
    if (n.parentId === null || n.text.replace(/\D/g, '').length < 4) return false;
    const parent = nodes[n.parentId], at = parent.childIds.indexOf(n.id);
    // Next to it, and not anywhere in a long form: a quantity further down stays readable.
    return CODE_WORD.test(plain(parent)) || parent.childIds.slice(Math.max(0, at - 2), at + 3).some((id) => id !== n.id && CODE_WORD.test(plain(nodes[id])));
  };
  /** A code that is typed into one small box per digit. */
  const digitBox = (n: PageNode): boolean => n.kind === 'field' && /^\d$/.test(n.value) && nodes.filter((o) => o.kind === 'field' && Math.abs(o.rect.y - n.rect.y) < 8 && Math.abs(o.rect.w - n.rect.w) < 8).length >= 4;
  return nodes.map((n) => {
    const names = `${idWords(n.code)} ${idWords(n.testId)} ${n.name} ${n.placeholder}`, found: string[] = [];
    const clean = (s: string) => { const m = maskText(s); found.push(...m.found); return m.text; };
    const hideAll = (s: string, word: string) => { found.push(s); return word; };
    let value = '', text: string;
    if (n.secret) { value = n.filled ? '[hidden]' : ''; if (n.filled) found.push('\u0000secret'); }
    else if (n.value && n.kind === 'field' && FIELD_PHONE.test(names) && n.value.replace(/\D/g, '').length >= 5) value = hideAll(n.value, '[phone]');
    else if (n.value && n.kind === 'field' && FIELD_CARD.test(names)) value = hideAll(n.value, '[hidden]');
    else if (n.value && /^\s*\d(?:[ -]?\d){0,7}\s*$/.test(n.value) && (CODE_WORD.test(names) || digitBox(n))) value = hideAll(n.value, '[code]');
    else value = clean(n.value);
    if (/^\s*\d(?:[ -]?\d){3,7}\s*$/.test(n.text) && (CODE_WORD.test(names) || codeNear(n))) text = hideAll(n.text, '[code]');
    else text = clean(n.text);
    // A name that repeats the hidden words would give them away.
    const name = found.some((f) => f && n.name === f) ? '[hidden]' : clean(n.name);
    return { name, text, value, placeholder: clean(n.placeholder), found };
  });
}

/** Where the picture must be painted over. An element is skipped when elements inside it show the same private text. */
export function privateBoxes(nodes: PageNode[], masked: MaskedNode[] = maskNodes(nodes)): Box[] {
  const shows = (n: PageNode) => n.rect.w > 0 && n.rect.h > 0;
  const below = (n: PageNode): string[] => n.childIds.flatMap((id) => [...(shows(nodes[id]) ? masked[id].found : []), ...below(nodes[id])]);
  return nodes.filter((n) => masked[n.id].found.length && shows(n) && !masked[n.id].found.every((f) => below(n).includes(f))).map((n) => n.rect);
}

/** Paints boxes over the picture itself, so the pixels are gone and not only covered. */
export function paintOver(img: Image, boxes: Box[], pad = 3): void {
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x - pad)), x1 = Math.min(img.width, Math.ceil(b.x + b.w + pad));
    const y0 = Math.max(0, Math.floor(b.y - pad)), y1 = Math.min(img.height, Math.ceil(b.y + b.h + pad));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4, edge = x < x0 + 2 || x >= x1 - 2 || y < y0 + 2 || y >= y1 - 2;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = edge ? 20 : 120;
      img.data[i + 3] = 255;
    }
  }
}
