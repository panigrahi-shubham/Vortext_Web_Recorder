// Decides, with fixed rules, whether an action could pay, call, message, delete or post. Such an action needs the
// person's approval each time. When a control has no name at all, nobody can tell what it does, so that needs approval too.
// This is a safety net and not a proof: a website can hide a payment behind a button called "Next".
import type { Step, TargetRef } from '../types';
import type { PageNode } from './collect';
import { idWords } from './privacy';

export type RiskKind = 'pay' | 'call' | 'message' | 'delete' | 'post' | 'unknown' | 'memory';
export interface Risk { kind: RiskKind; because: string }

const WORDS: [RiskKind, RegExp][] = [
  ['pay', /\b(?:pay|payment|buy|purchase|place (?:the |an |my )?order|order now|confirm (?:the |my )?(?:order|payment|booking)|(?:upi|payment|order|booking) (?:confirm|submit|place)|book now|subscribe|recharge|top ?up|donate|transfer|withdraw|send money|check ?out and pay|complete (?:the |my )?(?:order|purchase|payment))\b|भुगतान|पे करें|खरीदें|ऑर्डर करें|చెల్లించ|కొనండి|కొనుగోలు/i],
  ['call', /\b(?:call|dial|video call|voice call)\b|कॉल|కాల్/i],
  ['message', /\b(?:send|reply|sms|whats ?app|share|invite|message|email|e-mail|enquire|enquiry|inquiry|get best price|request (?:a )?quote|forward)\b|संदेश|भेजें|साझा|సందేశ|పంపు|పంపండి/i],
  ['delete', /\b(?:delete|erase|clear all|clear data|discard|deactivate|archive|unsubscribe|close account|cancel (?:the |my )?(?:order|booking|subscription)|reset(?: app)?(?: data)?|trash|wipe|uninstall|reject)\b|हटाएं|हटाएँ|मिटाएं|मिटाएँ|తొలగించ/i],
  ['delete', /\bremove\b(?! (?:filter|sort))/i],
  ['post', /\b(?:post|publish|tweet|upload|approve|(?:submit|write|send|add) (?:a |your )?(?:review|feedback|rating|comment))\b|पोस्ट|प्रकाशित|పోస్ట్/i],
];
/** Counts only as the visible name: hidden descriptions such as "Submit search button" are common on harmless controls. */
const SUBMIT = /^\s*(?:submit|सबमिट करें|జమ చేయండి)\s*$/i;
/** Says nothing by itself; the dialog around it does. */
const YES = /^\s*(?:yes|ok|okay|confirm|continue|proceed|agree|accept|allow|done|yes,.*|हाँ|हां|ठीक है|అవును|సరే)\s*[.!]?\s*$/i;
/** Words that only name a place, a setting or something that arrived, which are safe to open. */
const PLACES = /\b(?:messages|calls|payments|payment methods?|orders|(?:purchase|payment|order) (?:reports?|history|summary|summaries)|comments|(?:incoming|received|otp) (?:sms|messages?)|(?:sms|e-?mail) (?:code|otp|banner|autofill)|shared|recent calls|call history|phone number|email address|e-mail address|your e-?mail|post office|post code|postcode|blog posts?|posts)\b/gi;
/** "Do not share this code" warns; it is not a button that shares. Only the word right after "not" is left out. */
const WARNS = /\b(?:do not|don[’']t|never)\s+\w+/gi;

export function riskOfText(text: string): Risk | null {
  const plain = text.replace(PLACES, ' ').replace(WARNS, ' ');
  for (const [kind, words] of WORDS) { const m = words.exec(plain); if (m) return { kind, because: m[0].trim() }; }
  return null;
}

export function riskOfLink(url: string): Risk | null {
  if (/^(?:tel|callto|sip):/i.test(url)) return { kind: 'call', because: 'the link starts a call' };
  if (/^(?:sms|smsto|mms|mailto|whatsapp|tg):/i.test(url) || /^https?:\/\/(?:wa\.me|api\.whatsapp\.com)\//i.test(url)) return { kind: 'message', because: 'the link starts a message' };
  if (/^(?:upi|paytm|phonepe|gpay|tez):/i.test(url)) return { kind: 'pay', because: 'the link starts a payment' };
  let path = '';
  try { path = decodeURIComponent(new URL(url).pathname); } catch { /* no address */ }
  // An address such as /orders/12/delete acts as soon as it is opened.
  const last = idWords(path.split('/').filter(Boolean).slice(-1)[0] ?? '');
  const r = last && !/ .* .* /.test(last) ? riskOfText(last) : null;
  return r && (r.kind === 'delete' || r.kind === 'pay') ? { kind: r.kind, because: `the address ends with "${last}"` } : null;
}

const parents = (nodes: PageNode[], n: PageNode): PageNode[] => { const out: PageNode[] = []; for (let p = n.parentId; p !== null; p = nodes[p].parentId) out.push(nodes[p]); return out; };
const wordsIn = (nodes: PageNode[], n: PageNode): string[] => [n.name, n.text, ...n.childIds.flatMap((id) => wordsIn(nodes, nodes[id]))].filter(Boolean);
const CONTROLS = new Set(['button', 'link', 'check', 'select', 'field']);

/** Visible words of the smallest box around an element, such as the row it is in: tells one "Delete" from another. */
export function rowOf(nodes: PageNode[], n: PageNode): string | null {
  const words = (m: PageNode): string[] => (m === n ? [] : [m.text || (m.childIds.length ? '' : m.name), ...m.childIds.flatMap((id) => words(nodes[id]))].filter(Boolean));
  for (const p of parents(nodes, n)) { const found = words(p); if (found.length) return found.join(' · '); }
  return null;
}

/** Words of the smallest box around a control that says more than the control itself, such as a question. */
function around(nodes: PageNode[], n: PageNode, own: string): string | null {
  for (const p of parents(nodes, n)) {
    const other = [...new Set(wordsIn(nodes, p))].filter((t) => t.trim() !== own.trim() && !/^(?:cancel|no|back|close)$/i.test(t.trim()));
    if (other.length) return other.length <= 12 ? other.join(' · ') : null;
  }
  return null;
}

/** What a click on this element could do. */
export function riskOfClick(nodes: PageNode[], chosen: PageNode): Risk | null {
  // A click on an icon or on the words inside a button presses the button.
  const control = CONTROLS.has(chosen.kind) ? chosen : parents(nodes, chosen).slice(0, 4).find((p) => CONTROLS.has(p.kind));
  const n = control ?? chosen;
  if (n.kind === 'field' || n.kind === 'select') return null; // choosing a field does nothing yet
  if (n.href) { const r = riskOfLink(n.href); if (r) return r; }
  const area = n.rect.w * n.rect.h, inside = n.kind === 'box' || area > 250_000 ? [] : n.childIds.flatMap((id) => wordsIn(nodes, nodes[id]));
  const names = [chosen.name, chosen.text, n.name, n.text, idWords(n.testId), idWords(n.code), ...inside].filter(Boolean);
  // The title of an article that is a link opens the article, whatever its words say.
  const title = n.kind === 'link' && /^https?:/i.test(n.href) && (n.name || n.text).split(/\s+/).length > 4;
  if (!title) for (const s of names) { const r = riskOfText(s); if (r) return r; }
  const visible = n.name || n.text || inside[0] || '';
  if (SUBMIT.test(visible)) return { kind: 'post', because: visible.trim() };
  if (YES.test(visible)) {
    const question = around(nodes, n, visible), r = question ? riskOfText(question) : null;
    if (r) return { kind: r.kind, because: `${visible.trim()} (the box around it says "${r.because}")` };
  }
  if (!names.length && control) return { kind: 'unknown', because: 'this control has no name, so nobody can tell what it does' };
  return null;
}

/** Enter in a form presses its button. */
export function riskOfEnter(nodes: PageNode[], field: PageNode | undefined): Risk | null {
  if (!field || field.tag === 'textarea') return null;
  if (!CONTROLS.has(field.kind) || field.kind !== 'field') return riskOfClick(nodes, field);
  const send = nodes.find((n) => field.form !== null && n.form === field.form && n.frame === field.frame && n.submit), r = send ? riskOfClick(nodes, send) : null;
  return r && { kind: r.kind, because: `Enter presses "${(send!.name || send!.text).slice(0, 60)}"` };
}

const partsText = (t: TargetRef | null | undefined): string[] => (t ? [t.name ?? '', t.text ?? '', idWords(t.testId ?? ''), ...t.chain.parts.flatMap((p) => ('name' in p && typeof p.name === 'string' ? [p.name] : 'value' in p && typeof p.value === 'string' ? [p.kind === 'testId' ? idWords(p.value) : p.value] : []))] : []);

/** Steps of a test that need approval before the test may repeat them. */
export function riskySteps(steps: Step[]): { step: number; risk: Risk }[] {
  return steps.flatMap((s, i) => {
    const found = (risk: Risk) => [{ step: i + 1, risk }];
    if (s.dialog?.action === 'accept') { const r = riskOfText(s.dialog.message); if (r) return found(r); }
    if (s.kind === 'goto') { const r = i > 0 ? riskOfLink(s.value ?? '') : null; return r ? found(r) : []; }
    if (!['click', 'dblclick', 'press', 'check', 'uncheck', 'select'].includes(s.kind) || s.kind === 'press' && s.target?.role === 'textbox') return [];
    if (s.target?.kind === 'coords' || s.clickStyle === 'coords') return found({ kind: 'unknown', because: 'it clicks a point without a name' });
    const words = partsText(s.target), risk = words.map(riskOfText).find((r) => r) ?? (words.some((w) => SUBMIT.test(w)) ? { kind: 'post' as const, because: 'Submit' } : null);
    return risk ? found(risk) : [];
  });
}
