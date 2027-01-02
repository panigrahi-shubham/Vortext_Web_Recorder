// Reads what is on a page, as a flat list of elements with their places. Runs a fixed script that only reads.
// Uses the same rules for roles and names as the recorder (page-core.js), so that both speak of the same things.
import type { Frame, Page } from 'playwright';

export interface Box { x: number; y: number; w: number; h: number }
export type NodeKind = 'button' | 'link' | 'field' | 'check' | 'select' | 'image' | 'heading' | 'text' | 'box';

export interface PageNode {
  id: number;
  parentId: number | null;
  childIds: number[];
  /** Index into the frames that were read, and the number of the element in that frame. */
  frame: number;
  tid: number;
  kind: NodeKind;
  tag: string;
  role: string | null;
  /** The name that a screen reader says. */
  name: string;
  /** The words that stand in the element itself. */
  text: string;
  /** What a field holds. Empty for passwords, see `filled`. */
  value: string;
  filled: boolean;
  placeholder: string;
  testId: string;
  /** id, name and autocomplete of the element: what the developers call it. */
  code: string;
  href: string;
  secret: boolean;
  disabled: boolean;
  checked: boolean | null;
  expanded: boolean | null;
  selected: boolean | null;
  options: string[];
  image: 'ok' | 'broken' | 'loading' | null;
  /** Says that something is being loaded. */
  loading: boolean;
  /** On the page in CSS pixels, seen from the top left corner of the window. */
  rect: Box;
  /** Where its letters are. */
  ink: Box | null;
  cut: { x: boolean; y: boolean; dots: boolean };
  /** Fixed to the window, or the element with a scroll bar that holds it. */
  fixed: boolean;
  scroller: number | null;
  /** The box with its own background that lifts it above the page, such as a dialog. */
  layer: number | null;
  /** What lies on top of its middle: the element there, when it is not a part of this one. */
  under: { name: string; fixed: boolean; tid: number } | null;
  form: number | null;
  submit: boolean;
  /** A canvas, a video or another thing whose words cannot be read. */
  opaque: boolean;
}

export interface PageRead {
  url: string;
  title: string;
  size: { width: number; height: number };
  scroll: { y: number; height: number; x: number; width: number };
  nodes: PageNode[];
  frames: Frame[];
  /** Parts of the window that belong to other websites. Their content is not read. */
  foreign: Box[];
  /** Elements that did not fit into the list. */
  more: number;
  shifts: { at: number; value: number; moved: { name: string; dy: number }[] }[];
}

const MAX = 1500;

const SCRIPT = `(function (max) {
  var T = window.__tphub;
  if (!T || !document.body) return null;
  var out = [], left = 0, vw = innerWidth, vh = innerHeight;
  var CONTROL = { button: 'button', link: 'link', textbox: 'field', searchbox: 'field', spinbutton: 'field', combobox: 'select', listbox: 'select', checkbox: 'check', radio: 'check', 'switch': 'check',
    slider: 'field', tab: 'button', menuitem: 'button', menuitemcheckbox: 'check', menuitemradio: 'check', option: 'button', treeitem: 'button' };
  var SKIP = /^(script|style|template|noscript|head|meta|link|title|br|wbr|option|optgroup|datalist|source|track|param)$/;
  var LOADS = /(^|[-_ ])(spinner|loader|loading|skeleton|shimmer|progress-circular)([-_ ]|$)/i;
  function norm(s) { return String(s == null ? '' : s).replace(/\\s+/g, ' ').trim(); }
  function box(r) { return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; }
  function kids(el) {
    if (el.tagName === 'SLOT' && el.assignedNodes) { var a = el.assignedNodes(); if (a.length) return a; }
    return (el.shadowRoot || el).childNodes;
  }
  function ownText(el) { var s = ''; kids(el).forEach(function (n) { if (n.nodeType === 3) s += n.nodeValue; }); return norm(s); }
  function phrase(el) {
    // words with a bold or a coloured part in between are still one text
    return !el.querySelector('a,button,input,select,textarea,img,svg,canvas,video,iframe,ul,ol,table,div,p,h1,h2,h3,h4,h5,h6,[role],[tabindex],[onclick],[data-testid]') && !el.shadowRoot;
  }
  function inkOf(el) {
    var r = document.createRange(), b = null;
    kids(el).forEach(function (n) { if (n.nodeType !== 3 || !n.nodeValue.trim()) return; r.selectNodeContents(n); var q = r.getBoundingClientRect(); if (!q.width) return;
      b = b ? { left: Math.min(b.left, q.left), top: Math.min(b.top, q.top), right: Math.max(b.right, q.right), bottom: Math.max(b.bottom, q.bottom) } : { left: q.left, top: q.top, right: q.right, bottom: q.bottom }; });
    return b && box({ left: b.left, top: b.top, width: b.right - b.left, height: b.bottom - b.top });
  }
  function walk(el, parent, scroller, fixed, pointer, form, layer) {
    var tag = el.tagName.toLowerCase();
    if (SKIP.test(tag) || T.isOwnUi(el)) return;
    var st = getComputedStyle(el);
    if (st.display === 'none' || el.getAttribute('aria-hidden') === 'true' && !el.querySelector('input,button,a')) return;
    var r = el.getBoundingClientRect(), role = T.getRole(el), type = (el.getAttribute('type') || '').toLowerCase();
    var kind = role && CONTROL[role] || (tag === 'input' ? 'field' : null);
    if (!kind && el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) kind = 'field';
    var hand = st.cursor === 'pointer';
    if (!kind && (el.hasAttribute('onclick') || hand && !pointer) && tag !== 'label' && tag !== 'body') kind = 'button';
    var seen = st.visibility !== 'hidden' && st.visibility !== 'collapse' && Number(st.opacity) > 0.02 && r.width > 0 && r.height > 0;
    if (!seen && kind === 'check' && el.labels && el.labels[0]) { var lr = el.labels[0].getBoundingClientRect(); if (lr.width > 0 && lr.height > 0) { r = lr; seen = true; } } // a drawn checkbox over a hidden one
    if (Number(st.opacity) <= 0.02 && !seen) return;
    var image = tag === 'img' || tag === 'svg' || tag === 'canvas' || tag === 'video' || role === 'img';
    if (!kind && image) kind = 'image';
    var heading = role === 'heading', text = '', whole = false;
    if (kind === 'field' || kind === 'select' && (tag === 'select' || tag === 'input')) whole = true;
    else if (!image) { text = ownText(el); if (text && phrase(el)) { text = norm(el.innerText !== undefined ? el.innerText : el.textContent); whole = true; } }
    if (!kind) kind = heading ? 'heading' : text ? 'text' : 'box';
    if (image) whole = true;
    var isForm = tag === 'form', me = null;
    if (st.position === 'fixed' || st.position === 'sticky') fixed = true;
    if (seen && tag !== 'body' && st.position !== 'static' && (st.backgroundImage !== 'none' || !/^transparent$|, 0(\\.[0-4]\\d*)?\\)$/.test(st.backgroundColor))) layer = out.length;
    if (seen) {
      if (out.length >= max) { left++; return; }
      var field = kind === 'field' || kind === 'select', secret = field && T.isSecretField(el), value = field ? (tag === 'select' ? '' : 'value' in el ? String(el.value) : el.innerText || '') : '';
      if (type === 'file') value = el.files && el.files.length ? el.files.length + ' file(s)' : '';
      var opts = tag === 'select' ? Array.prototype.slice.call(el.options, 0, 30).map(function (o) { return norm(o.label || o.textContent); }) : [];
      if (tag === 'select' && el.selectedOptions && el.selectedOptions[0]) value = norm(el.selectedOptions[0].label || el.selectedOptions[0].textContent);
      var words = heading || image || CONTROL[role] || kind !== 'text' && kind !== 'box' ? T.accessibleName(el, role) || (kind === 'button' ? norm(el.textContent).slice(0, 200) : '') : norm(el.getAttribute('aria-label'));
      var ink = text ? inkOf(el) : null, hid = /hidden|clip/, over = { x: hid.test(st.overflowX), y: hid.test(st.overflowY) };
      var ck = el.checked !== undefined && (type === 'checkbox' || type === 'radio') ? !!el.checked : el.getAttribute('aria-checked') ? el.getAttribute('aria-checked') === 'true' : null;
      var bool = function (a) { var v = el.getAttribute(a); return v === 'true' ? true : v === 'false' ? false : null; };
      var button = kind === 'button' && (tag === 'button' || tag === 'input');
      me = { id: out.length, parentId: parent, tid: T.register(el), kind: kind, tag: tag, role: role, name: words, text: text.slice(0, 2000), value: secret ? '' : String(value).slice(0, 2000), filled: !!value,
        placeholder: norm(el.getAttribute('placeholder')), testId: el.getAttribute(T.cfg.testIdAttr || 'data-testid') || '', code: [el.id, el.getAttribute('name'), el.getAttribute('autocomplete'), type].filter(Boolean).join(' '),
        href: tag === 'a' ? el.href : '', secret: secret, disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true' || !!(el.closest && el.closest('fieldset[disabled]') && field), checked: ck, expanded: bool('aria-expanded'), selected: bool('aria-selected'), options: opts,
        image: tag === 'img' ? (!el.getAttribute('src') && !el.getAttribute('srcset') ? 'broken' : !el.complete ? 'loading' : el.naturalWidth ? 'ok' : 'broken') : null,
        loading: role === 'progressbar' && !el.getAttribute('aria-valuenow') || el.getAttribute('aria-busy') === 'true' || LOADS.test(typeof el.className === 'string' ? el.className : '') || /^\\s*(loading|please wait|fetching|processing|just a moment)\\b/i.test(text) && text.length < 40,
        rect: box(r), ink: ink, cut: { x: !!text && over.x && el.scrollWidth > el.clientWidth + 1, y: !!text && over.y && el.scrollHeight > el.clientHeight + 2, dots: st.textOverflow === 'ellipsis' || Number(st.webkitLineClamp) > 0 },
        fixed: fixed, scroller: scroller, layer: layer, under: null, form: form, submit: button && (type === 'submit' || type === 'image' || tag === 'button' && !type && !!el.form), opaque: tag === 'canvas' || tag === 'video' || tag === 'object' || tag === 'embed', el: el };
      out.push(me);
    }
    if (whole || tag === 'iframe' || tag === 'frame') return;
    var mine = me ? me.id : parent, sc = scroller;
    if (me && (/auto|scroll/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 2 || /auto|scroll/.test(st.overflowX) && el.scrollWidth > el.clientWidth + 2)) sc = me.id;
    Array.prototype.forEach.call(kids(el), function (c) { if (c.nodeType === 1) walk(c, mine, sc, fixed, hand, isForm && me ? me.id : form, layer); });
  }
  walk(document.body, null, null, false, false, null, null);
  function inside(a, b) { for (var n = b; n; n = n.parentNode || n.host) if (n === a) return true; return false; }
  out.forEach(function (n) {
    var el = n.el, r = n.rect; delete n.el; n.childIds = [];
    if (n.kind === 'box' || n.kind === 'text' || n.kind === 'heading') return;
    var x0 = Math.max(0, r.x), x1 = Math.min(vw, r.x + r.w), y0 = Math.max(0, r.y), y1 = Math.min(vh, r.y + r.h);
    if (x1 - x0 < 2 || y1 - y0 < 2) return;
    var top = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
    for (; top && top.shadowRoot;) { var deep = top.shadowRoot.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2); if (!deep || deep === top) break; top = deep; }
    if (!top || T.isOwnUi(top) || inside(el, top) || inside(top, el) || getComputedStyle(el).pointerEvents === 'none') return;
    if (el.labels && Array.prototype.some.call(el.labels, function (l) { return inside(l, top); })) return;
    var fixed = false; for (var p = top; p && p.nodeType === 1; p = p.parentNode) if (/fixed|sticky/.test(getComputedStyle(p).position)) { fixed = true; break; }
    n.under = { name: norm(T.accessibleName(top, T.getRole(top)) || top.textContent).slice(0, 80) || top.tagName.toLowerCase(), fixed: fixed, tid: T.register(top) };
  });
  out.forEach(function (n) { if (n.parentId !== null) out[n.parentId].childIds.push(n.id); });
  var d = document.scrollingElement || document.documentElement;
  return { url: location.href, title: document.title, size: { width: vw, height: vh }, scroll: { y: Math.round(d.scrollTop), height: d.scrollHeight, x: Math.round(d.scrollLeft), width: d.scrollWidth }, nodes: out, more: left,
    shifts: (window.__vortexShifts || []).splice(0) };
})(${MAX})`;

/** Collects layout shifts from the start of every page. Reading them empties the list. */
export const SHIFTS = `(function () {
  if (window.__vortexShifts || window !== window.top || typeof PerformanceObserver === 'undefined') return;
  var list = window.__vortexShifts = [];
  try {
    new PerformanceObserver(function (l) {
      l.getEntries().forEach(function (e) {
        // While the page is being drawn for the first time, nobody has anything to click yet.
        var drawn = performance.getEntriesByName('first-contentful-paint')[0];
        if (e.hadRecentInput || list.length > 50 || !drawn || e.startTime < drawn.startTime + 100) return;
        list.push({ at: performance.timeOrigin + e.startTime, value: e.value, moved: (e.sources || []).map(function (s) {
          var n = s.node && (s.node.nodeType === 1 ? s.node : s.node.parentElement);
          return { name: n ? String(n.innerText || n.getAttribute('aria-label') || n.tagName).replace(/\\s+/g, ' ').trim().slice(0, 80) : '', dy: Math.round(s.currentRect.top - s.previousRect.top) };
        }) });
      });
    }).observe({ type: 'layout-shift', buffered: true });
  } catch (e) { /* not in this browser */ }
})();`;

type Raw = Omit<PageRead, 'frames' | 'foreign' | 'nodes'> & { nodes: Omit<PageNode, 'frame'>[] };

/** `mayRead` says which addresses belong to the website under test. Other frames are only located. */
export async function readPage(page: Page, mayRead: (url: string) => boolean): Promise<PageRead | null> {
  const main = page.mainFrame();
  const top = (await main.evaluate(SCRIPT)) as Raw | null;
  if (!top) return null;
  const out: PageRead = { ...top, nodes: top.nodes.map((n) => ({ ...n, frame: 0 })), frames: [main], foreign: [] };
  const fromParent = (f: Frame): boolean => /^(?:about:|blob:|data:|$)/.test(f.url()) ? (f.parentFrame() ? fromParent(f.parentFrame()!) : mayRead(f.url())) : mayRead(f.url());
  for (const f of page.frames()) {
    if (f === main || f.isDetached()) continue;
    const handle = await f.frameElement().catch(() => null), b = await handle?.boundingBox().catch(() => null);
    await handle?.dispose().catch(() => {});
    if (!b || b.width < 4 || b.height < 4) continue;
    const at: Box = { x: b.x, y: b.y, w: b.width, h: b.height };
    const raw = fromParent(f) ? ((await f.evaluate(SCRIPT).catch(() => null)) as Raw | null) : null;
    if (!raw) { out.foreign.push(at); continue; }
    const base = out.nodes.length, no = out.frames.push(f) - 1, move = (r: Box): Box => ({ ...r, x: r.x + at.x, y: r.y + at.y }), shift = (i: number | null) => (i === null ? null : i + base);
    for (const n of raw.nodes) out.nodes.push({ ...n, id: n.id + base, parentId: shift(n.parentId), childIds: n.childIds.map((c) => c + base), scroller: shift(n.scroller), layer: shift(n.layer), form: shift(n.form), frame: no, rect: move(n.rect), ink: n.ink && move(n.ink) });
    out.more += raw.more;
  }
  return out;
}

/** True when a part of the element is inside the window. */
export const inWindow = (n: { rect: Box }, size: { width: number; height: number }): boolean => n.rect.x < size.width && n.rect.y < size.height && n.rect.x + n.rect.w > 0 && n.rect.y + n.rect.h > 0;
/** What a person would call this element. */
export const nameOf = (n: PageNode): string => n.name || n.text || n.placeholder || n.value || n.testId || n.role || n.tag;
