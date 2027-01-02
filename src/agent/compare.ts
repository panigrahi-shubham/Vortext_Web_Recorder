// Compares one page in two versions: two builds, two addresses or two window sizes. Fixed rules, no AI.
// Only texts with private data already hidden are kept, so a saved page can stay on the disk.
import type { PageNode, PageRead } from './collect';
import { crop, gray, resizeGray, type Image } from './png';
import { maskId, type MaskedNode } from './privacy';

export type ItemKind = 'text' | 'button' | 'field' | 'image';
/** `box` is in shares of the window, so that two window sizes can be compared. */
export interface Item { kind: ItemKind; text: string; id: string; box: { x: number; y: number; w: number; h: number } }
export interface SavedScreen { name: string; site: string; url: string; at: string; window: string; items: Item[] }
export interface Difference { kind: 'text' | 'button' | 'field' | 'image' | 'order'; what: string }

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Top to bottom, and left to right inside a row. */
export function inReadingOrder<T extends { box: Item['box'] }>(items: T[]): T[] {
  const rows: T[][] = [];
  for (const it of [...items].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)) {
    const row = rows.at(-1), mid = it.box.y + it.box.h / 2;
    if (row && mid < row[0].box.y + row[0].box.h && Math.abs(mid - (row[0].box.y + row[0].box.h / 2)) < 0.02) row.push(it); else rows.push([it]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a.box.x - b.box.x));
}

export function itemsOf(read: PageRead, masked: MaskedNode[]): Item[] {
  const { nodes, size } = read, items: Item[] = [];
  const inside = (n: PageNode): boolean => n.parentId !== null && (['button', 'link'].includes(nodes[n.parentId].kind) || inside(nodes[n.parentId]));
  for (const n of nodes) {
    if (n.rect.w < 6 || n.rect.h < 6 || n.rect.x >= size.width || n.rect.x + n.rect.w <= 0) continue;
    const m = masked[n.id], field = n.kind === 'field' || n.kind === 'select';
    if (n.kind === 'box' || n.kind !== 'image' && inside(n)) continue; // the words of a button are its name
    const text = clean(field || n.kind === 'check' ? m.name || m.placeholder : n.kind === 'button' || n.kind === 'link' ? m.name || m.text : n.kind === 'image' ? m.name : m.text || m.name);
    if (!text && n.kind !== 'image' || n.kind === 'image' && !n.name && n.tag !== 'img') continue;
    items.push({ kind: field ? 'field' : n.kind === 'image' ? 'image' : ['button', 'link', 'check'].includes(n.kind) ? 'button' : 'text', text, id: maskId(n.testId), box: { x: n.rect.x / size.width, y: n.rect.y / size.height, w: n.rect.w / size.width, h: n.rect.h / size.height } });
  }
  return inReadingOrder(items);
}

const quote = (s: string) => `"${s.slice(0, 120)}"`;
const word = { text: 'text', button: 'button', field: 'field', image: 'image' } as const;

function closeness(a: string, b: string): number {
  const x = a.toLowerCase().slice(0, 200), y = b.toLowerCase().slice(0, 200);
  if (x === y) return 1;
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[y.length] / Math.max(x.length, y.length, 1);
}

/** Share of a 16x16 copy that differs clearly. */
function unlike(a: Image, b: Image): number {
  const [x, y] = [a, b].map((i) => resizeGray(gray(i), i.width, i.height, 16, 16));
  return x.reduce((n, v, i) => n + (Math.abs(v - y[i]) > 24 ? 1 : 0), 0) / x.length;
}

export interface Side { screen: SavedScreen; img: Image | null }

/** `a` is the kept page, `b` the one that is open now. */
export function compare(a: Side, b: Side): { differences: Difference[]; same: number; not_compared: string[] } {
  const out: Difference[] = [], notes: string[] = [], [na, nb] = [`"${a.screen.name}"`, 'now'];
  let same = 0;
  const left = a.screen.items.filter((i) => i.kind !== 'image'), right = b.screen.items.filter((i) => i.kind !== 'image');
  const pairs: [Item, Item][] = [], ua = new Set(left), ub = new Set(right);
  const pair = (x: Item, y: Item) => { pairs.push([x, y]); ua.delete(x); ub.delete(y); };
  const far = (x: Item, y: Item) => Math.abs(x.box.y - y.box.y) + Math.abs(x.box.x - y.box.x);
  for (const exactKind of [true, false]) for (const x of left) {
    if (!ua.has(x)) continue;
    const y = [...ub].filter((r) => r.text === x.text && (!exactKind || r.kind === x.kind)).sort((p, q) => far(x, p) - far(x, q))[0];
    if (y) pair(x, y);
  }
  // The rest: the same ID, or nearly the same text in nearly the same place, is one control that changed.
  for (const x of [...ua]) {
    const best = [...ub].map((y) => ({ y, score: (x.id && x.id === y.id ? 1 : 0) + closeness(x.text, y.text) + (far(x, y) < 0.04 ? 0.35 : 0) - Math.min(0.5, far(x, y)) })).sort((p, q) => q.score - p.score)[0];
    if (best && best.score >= 0.75) pair(x, best.y);
  }
  for (const [x, y] of pairs) {
    if (x.text !== y.text) {
      const letters = x.text.toLowerCase() === y.text.toLowerCase();
      out.push({ kind: x.kind === 'image' ? 'text' : x.kind, what: `The ${word[x.kind]} ${quote(x.text)} is ${quote(y.text)} ${nb}${letters ? ' (only capital letters differ)' : ''}.` });
    } else if (x.kind !== y.kind) out.push({ kind: x.kind === 'button' || y.kind === 'button' ? 'button' : 'field', what: `${quote(x.text)} is a ${word[x.kind]} in ${na} and a ${word[y.kind]} ${nb}.` });
    else same++;
  }
  for (const x of ua) out.push({ kind: x.kind === 'image' ? 'text' : x.kind, what: `The ${word[x.kind]} ${quote(x.text)} is in ${na}, but not ${nb}.` });
  for (const y of ub) out.push({ kind: y.kind === 'image' ? 'text' : y.kind, what: `The ${word[y.kind]} ${quote(y.text)} is there ${nb}, but not in ${na}.` });

  // ---- order: everything outside the longest run that both have in the same order
  const seq = pairs.map(([x, y]) => ({ x, i: left.indexOf(x), j: right.indexOf(y) })).sort((p, q) => p.i - q.i);
  const best: number[] = [], prev: number[] = [];
  seq.forEach((s, k) => { best[k] = 1; prev[k] = -1; for (let m = 0; m < k; m++) if (seq[m].j < s.j && best[m] + 1 > best[k]) { best[k] = best[m] + 1; prev[k] = m; } });
  const kept = new Set<number>();
  for (let k = best.indexOf(Math.max(0, ...best)); k >= 0; k = prev[k]) kept.add(k);
  seq.forEach((s, k) => { if (!kept.has(k)) { const before = right[s.j - 1]; out.push({ kind: 'order', what: `${quote(s.x.text)} is in another place in the order: ${nb} it comes ${before ? `after ${quote(before.text)}` : 'first'}.` }); } });
  if ([...left, ...right].some((i) => /\[(?:email|token|phone|card|code|hidden)\]/.test(i.text))) notes.push('Private values are hidden, so Vortex cannot say whether they are the same.');

  // ---- images
  const ia = a.screen.items.filter((i) => i.kind === 'image'), ib = b.screen.items.filter((i) => i.kind === 'image');
  if (ia.length !== ib.length) out.push({ kind: 'image', what: `There are ${ib.length} images ${nb} and ${ia.length} in ${na}.` });
  const free = new Set(ib);
  for (const x of ia) {
    const y = [...free].find((c) => (x.text && c.text === x.text || x.id && c.id === x.id || !x.text && !x.id && !c.id) && Math.abs(c.box.y - x.box.y) < 0.15) ;
    if (!y) { if (ia.length === ib.length) out.push({ kind: 'image', what: `The image ${quote(x.text || x.id || 'without a name')} is not in the same place ${nb}.` }); continue; }
    free.delete(y);
    const part = (s: Side, i: Item) => s.img && crop(s.img, i.box.x * s.img.width, i.box.y * s.img.height, i.box.w * s.img.width, i.box.h * s.img.height);
    if (x.box.y + x.box.h > 1 || y.box.y + y.box.h > 1 || x.box.y < 0 || y.box.y < 0) continue; // not whole in the picture
    const pa = part(a, x), pb = part(b, y);
    if (!pa || !pb || Math.min(pa.width, pa.height, pb.width, pb.height) < 12) continue;
    if (unlike(pa, pb) > 0.12) out.push({ kind: 'image', what: `The image ${quote(x.text || x.id || 'without a name')} looks different ${nb}.` });
    else same++;
  }
  return { differences: out, same, not_compared: notes };
}
