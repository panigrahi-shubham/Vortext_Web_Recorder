// One look at the page for the connected AI: elements and picture, with private data hidden in both.
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import { inWindow, nameOf, readPage, type PageNode, type PageRead } from './collect';
import { emptiness, shrink } from './frames';
import { decodePng, encodePng, gray, resize, type Image } from './png';
import { maskId, maskNodes, maskUrl, paintOver, privateBoxes, mask, type MaskedNode } from './privacy';

export interface Picture { data: string; width: number; height: number }
export interface Look {
  id: string;
  url: string;
  title: string;
  read: PageRead;
  masked: MaskedNode[];
  /** Without private data. Null when the page kept changing, or no picture was wanted. */
  safe: Image | null;
  grey: { data: Float32Array; width: number; height: number } | null;
  picture: Picture | null;
  blank: boolean;
  elements: string[];
  moreElements: number;
  /** Words that can be read on the page, for "what changed". */
  texts: string[];
  hidden: number;
}

export const toPicture = (img: Image): Picture => ({ data: encodePng(img).toString('base64'), width: img.width, height: img.height });
const MAX_LINES = 160;
const LISTED = new Set(['button', 'link', 'field', 'check', 'select', 'heading', 'text', 'image']);

const q = (s: string, max = 160) => JSON.stringify(s.length > max ? s.slice(0, max) + '…' : s);
export const refOf = (n: PageNode) => `e${n.id + 1}`;

/** One line for each element that means something. An image without a name is only listed when it is broken. */
export function lineOf(n: PageNode, m: MaskedNode, size: { width: number; height: number }): string {
  const kind = n.kind === 'check' ? n.role ?? 'checkbox' : n.kind, words = m.name || m.text, r = n.rect;
  return [refOf(n), kind, words ? q(words) : '', m.text && m.name && m.text !== m.name && !m.name.includes(m.text) ? `text=${q(m.text)}` : '', n.kind === 'field' || n.kind === 'select' ? (m.value ? `value=${q(m.value)}` : 'empty') : '',
    m.placeholder && m.placeholder !== words ? `hint=${q(m.placeholder, 80)}` : '', n.options.length ? `options=${q(n.options.map(mask).join(' | '), 300)}` : '', n.testId ? `test_id=${maskId(n.testId)}` : '',
    n.checked === null ? '' : n.checked ? 'on' : 'off', n.disabled ? 'disabled' : '', n.expanded === true ? 'open' : n.expanded === false ? 'closed' : '', n.selected ? 'selected' : '', n.image && n.image !== 'ok' ? `image ${n.image}` : '', n.opaque ? 'cannot be read, look at the picture' : '',
    inWindow(n, size) ? `at ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.w)}x${Math.round(r.h)}` : r.y >= size.height ? '(further down)' : r.y + r.h <= 0 ? '(further up)' : '(outside)'].filter(Boolean).join(' ');
}

export function listed(read: PageRead, masked: MaskedNode[]): PageNode[] {
  return read.nodes.filter((n) => {
    if (!LISTED.has(n.kind)) return false;
    if (n.kind === 'image') return !!n.name || n.image === 'broken' || n.opaque;
    if (n.kind !== 'text' && n.kind !== 'heading') return true;
    if (!n.text && !n.name) return false;
    // The words inside a button are already its name.
    for (let p = n.parentId; p !== null; p = read.nodes[p].parentId) if (['button', 'link'].includes(read.nodes[p].kind) && masked[p].name.includes(masked[n.id].text)) return false;
    return true;
  });
}

const shape = (p: PageRead) => p.nodes.map((n) => `${n.tag}|${n.name}|${n.text}|${n.value}|${n.filled}|${Math.round(n.rect.x)},${Math.round(n.rect.y)},${Math.round(n.rect.w)},${Math.round(n.rect.h)}`).join('\n');
export const samePage = (a: PageRead, b: PageRead) => a.url === b.url && shape(a) === shape(b);

export async function look(page: Page, o: { mayRead: (url: string) => boolean; picture: boolean }): Promise<Look> {
  let read = await readPage(page, o.mayRead), safe: Image | null = null, blank = false;
  for (let i = 0; i < 20 && !read; i++) { await new Promise((r) => setTimeout(r, 100)); read = await readPage(page, o.mayRead).catch(() => null); }
  if (!read) throw new Error('The page gives no content. It may still be loading, or it is not a web page.');
  const shifts = read.shifts;
  if (o.picture) for (let i = 0; i < 4 && !safe; i++) {
    const png = await page.screenshot({ scale: 'css' }), again = await readPage(page, o.mayRead);
    if (!again) continue;
    shifts.push(...again.shifts);
    const still = samePage(read, again), old = read;
    read = again;
    // While the page moves, nobody knows where the private words are in this picture.
    if (!still && i < 3) continue;
    const img = decodePng(png);
    blank = emptiness(shrink(img, 240)) !== null;
    paintOver(img, [...privateBoxes(read.nodes), ...(still ? [] : privateBoxes(old.nodes)), ...read.foreign]);
    safe = img;
  }
  read.shifts = shifts;
  const masked = maskNodes(read.nodes), all = listed(read, masked);
  // What is in the window comes first when the list is too long.
  const near = all.filter((n) => inWindow(n, read!.size)), lines = [...near, ...all.filter((n) => !near.includes(n))].slice(0, MAX_LINES).sort((a, b) => a.id - b.id);
  return {
    id: randomUUID().slice(0, 8), url: maskUrl(read.url), title: mask(read.title), read, masked, safe, blank,
    grey: safe && { data: gray(safe), width: safe.width, height: safe.height }, picture: safe && toPicture(safe.width > 1400 ? resize(safe, 1400, Math.round(safe.height * 1400 / safe.width)) : safe),
    elements: lines.map((n) => lineOf(n, masked[n.id], read!.size)), moreElements: all.length - lines.length + read.more,
    texts: [...new Set(all.flatMap((n) => [masked[n.id].name, masked[n.id].text, masked[n.id].value]).filter(Boolean))],
    hidden: masked.filter((m) => m.found.length).length,
  };
}

/** The element of an earlier look on the page as it is now. Null when it is gone, or is called something else. */
export function findAgain(old: PageRead, n: PageNode, now: PageRead): PageNode | null {
  const was = old.frames[n.frame], same = now.nodes.find((x) => x.tid === n.tid && now.frames[x.frame] === was && x.tag === n.tag);
  return old.url === now.url && same && nameOf(same) === nameOf(n) ? same : null;
}

/** Share of the pixels around a point that differ between two looks. */
export function changedAround(a: Look, b: Look, x: number, y: number, r = 40): number {
  if (!a.grey || !b.grey || a.grey.width !== b.grey.width || a.grey.height !== b.grey.height) return 1;
  let n = 0, diff = 0;
  for (let j = Math.max(0, Math.round(y) - r); j < Math.min(a.grey.height, y + r); j++) for (let i = Math.max(0, Math.round(x) - r); i < Math.min(a.grey.width, x + r); i++) {
    n++; if (Math.abs(a.grey.data[j * a.grey.width + i] - b.grey.data[j * a.grey.width + i]) > 24) diff++;
  }
  return n ? diff / n : 1;
}
