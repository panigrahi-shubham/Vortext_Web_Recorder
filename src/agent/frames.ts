// Watches the page after an action until the picture stands still, and says what was wrong on the way:
// a blank or black page, loading that does not end, and content that jumps. Fixed rules, no AI.
import type { Box, PageNode, PageRead } from './collect';
import { inWindow } from './collect';
import { decodePng, gray, type Image } from './png';
import { maskNodes, paintOver, privateBoxes } from './privacy';

export interface Source { screenshot(): Promise<Buffer>; read(): Promise<PageRead | null>; /** Requests of the page that are still running. */ pending(): number }
/** Times are milliseconds since the action. The picture was made somewhere between start and end. */
export interface Frame { start: number; end: number; img: Image; grey: Float32Array; full: { width: number; height: number }; /** What was on the page right before and right after the picture. */ before: PageRead | null; after: PageRead | null }
export interface Watched { frames: Frame[]; stable: boolean; stableAt: number; tookMs: number; every: number; pending: number; shifts: PageRead['shifts'] }

export type FlagName = 'BLANK_PAGE' | 'BLACK_PAGE' | 'STILL_LOADING' | 'NEVER_STANDS_STILL' | 'CONTENT_JUMPED';
export interface Flag { flag: FlagName; what: string; from_ms: number; to_ms: number; at_the_end: boolean }

/** Width of the small copies that are compared. */
const SMALL = 240, MAX_FRAMES = 60;
/** A blinking text cursor is less than this; a small loading wheel is more. */
const SAME = 0.0008;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Average of every block, so that thin text still counts. */
export function shrink(img: Image, width: number): Image {
  if (img.width <= width) return img;
  const f = img.width / width, height = Math.max(1, Math.round(img.height / f)), data = new Uint8Array(width * height * 4), step = Math.max(1, Math.floor(f / 4));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    const x1 = Math.min(img.width, Math.floor((x + 1) * f)), y1 = Math.min(img.height, Math.floor((y + 1) * f));
    for (let sy = Math.floor(y * f); sy < y1; sy += step) for (let sx = Math.floor(x * f); sx < x1; sx += step) {
      const i = (sy * img.width + sx) * 4;
      r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++;
    }
    const o = (y * width + x) * 4;
    data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; data[o + 3] = 255;
  }
  return { width, height, data };
}

/** Which part of the picture differs: share of the pixels, and the box around them. */
export function motion(a: Frame, b: Frame): { share: number; box: Box | null } {
  const w = a.img.width, h = a.img.height;
  if (w !== b.img.width || h !== b.img.height) return { share: 1, box: { x: 0, y: 0, w: 1, h: 1 } };
  let n = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (Math.abs(a.grey[i] - b.grey[i]) <= 10) continue;
    n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { share: n / (w * h), box: n ? { x: x0 / w, y: y0 / h, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / h } : null };
}

/** One colour where the content should be. */
export function emptiness(img: Image): 'black' | 'blank' | null {
  const counts = new Map<number, number>(), total = img.width * img.height;
  for (let i = 0; i < total * 4; i += 4) {
    const key = (img.data[i] >> 3 << 10) | (img.data[i + 1] >> 3 << 5) | img.data[i + 2] >> 3;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const [color, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  // Close shades count as one colour: a soft gradient is still an empty page.
  const near = [...counts].reduce((sum, [c, m]) => sum + (c !== color && [10, 5, 0].every((s) => Math.abs((c >> s & 31) - (color >> s & 31)) <= 1) ? m : 0), n);
  if (near / total < 0.998) return null;
  return [10, 5, 0].every((s) => (color >> s & 31) <= 1) ? 'black' : 'blank';
}

const visible = (p: PageRead): PageNode[] => p.nodes.filter((n) => inWindow(n, p.size));
/** Elements that say "loading". A list that holds the whole page is not one of them, unless it says so with a word. */
export const loadingSigns = (p: PageRead): PageNode[] => visible(p).filter((n) => n.loading && (n.rect.w * n.rect.h < 0.5 * p.size.width * p.size.height || !n.childIds.length));
const layout = (p: PageRead | null) => p && p.nodes.map((n) => `${n.tag}|${Math.round(n.rect.x)},${Math.round(n.rect.y)},${Math.round(n.rect.h)}`).join('\n');
const words = (p: PageRead | null) => p && p.nodes.map((n) => `${n.text}|${n.name}|${n.value}|${n.filled}|${Math.round(n.rect.x)},${Math.round(n.rect.y)},${Math.round(n.rect.w)}`).join('\n');

export interface WatchOptions { maxMs: number; /** While something says "loading", up to this. */ loadingMs: number; quietMs?: number }

/** Takes pictures and reads the page in turns until both stand still. Starts right after the action. */
export async function watch(page: Source, o: WatchOptions): Promise<Watched> {
  const t0 = Date.now(), at = () => Date.now() - t0, quiet = o.quietMs ?? 450;
  const frames: Frame[] = [], shifts: PageRead['shifts'] = [];
  const read = async () => { const p = await page.read().catch(() => null); if (p) shifts.push(...p.shifts); return p; };
  let now = await read(), stable = false, misses = 0;
  for (;;) {
    const start = at();
    let png: Buffer | null = null;
    try { png = await page.screenshot(); } catch (e) { if (++misses > 20) throw e; } // the page is being replaced
    const end = at(), next = await read();
    if (png) {
      const full = decodePng(png), img = shrink(full, SMALL);
      frames.push({ start, end, img, grey: gray(img), full: { width: full.width, height: full.height }, before: now, after: next });
      if (frames.length > MAX_FRAMES) frames.splice(MAX_FRAMES / 2, 1); // keep the first one, and thin out the middle of a long wait
    }
    const loading = !!next && loadingSigns(next).length > 0, busy = page.pending() > 0;
    if (png && next && !loading && !busy && layout(now) === layout(next)) {
      const f = frames.at(-1)!;
      let from = f;
      for (let i = frames.length - 2; i >= 0 && motion(frames[i], f).share <= SAME; i--) from = frames[i];
      stable = from !== f && f.end - from.start >= quiet;
    }
    now = next;
    if (stable || at() >= (loading || busy ? Math.max(o.maxMs, o.loadingMs) : o.maxMs)) break;
    await sleep(Math.max(20, 130 - (at() - start)));
  }
  let settled = frames.length - 1;
  while (settled > 0 && motion(frames[settled - 1], frames.at(-1)!).share <= SAME) settled--;
  return { frames, stable, stableAt: stable ? frames[settled]?.end ?? 0 : at(), tookMs: at(), every: frames.length > 1 ? Math.round((frames.at(-1)!.start - frames[0].start) / (frames.length - 1)) : 0, pending: page.pending(), shifts };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** `moves`: the action itself moves the content (a scroll), so moving is not a fault. `t0` is the clock when the action started. */
export function flagsOf(w: Watched, t0: number, moves = false): Flag[] {
  const flags: Flag[] = [], last = w.frames.at(-1), page = last?.after ?? last?.before;
  if (!last) return flags;

  // ---- blank and black: each stretch of empty pictures
  const empty = w.frames.map((f) => emptiness(f.img));
  for (let i = 0; i < empty.length; i++) {
    const kind = empty[i];
    if (!kind) continue;
    let j = i;
    while (j + 1 < empty.length && empty[j + 1] === kind) j++;
    const atEnd = j === empty.length - 1, from = w.frames[i].start, to = w.frames[j].end;
    i = j;
    if (!atEnd && to - from < 700) continue; // every new page is empty for a moment
    const named = page ? visible(page).filter((n) => n.text).length : 0, what = kind === 'black' ? 'a black' : 'an empty';
    flags.push({ flag: kind === 'black' ? 'BLACK_PAGE' : 'BLANK_PAGE', from_ms: from, to_ms: to, at_the_end: atEnd,
      what: atEnd ? `It ends on ${what} page (seen for ${seconds(to - from)}).${named ? ` It has ${named} texts that cannot be seen.` : ''}` : `It showed ${what} page for about ${seconds(to - from)}.` });
  }

  // ---- does it end?
  if (!w.stable) {
    const signs = page ? loadingSigns(page) : [];
    const tail = w.frames.filter((f) => f.end > w.tookMs - 1500), moving = tail.length > 1 && tail.slice(1).some((f, i) => motion(tail[i], f).share > SAME), prev = w.frames.at(-2);
    if (signs.length || w.pending) {
      const name = signs.map((n) => n.text || n.name).find(Boolean);
      const first = w.frames.find((f) => f.before && loadingSigns(f.before).length);
      flags.push({ flag: 'STILL_LOADING', what: signs.length ? `Still loading after ${seconds(w.tookMs)}${name ? ` ("${name.slice(0, 60)}")` : ''}.` : `${w.pending} request(s) of the page still run after ${seconds(w.tookMs)}, and the page does not say that it is loading.`, from_ms: first?.start ?? 0, to_ms: w.tookMs, at_the_end: true });
    } else if (moving) {
      const box = prev && motion(prev, last).box;
      flags.push({ flag: 'NEVER_STANDS_STILL', what: `The picture still changes after ${seconds(w.tookMs)}${box ? `, in the area ${where(box)}` : ''}. This can be an animation, a video, or loading that does not end.`, from_ms: 0, to_ms: w.tookMs, at_the_end: true });
    }
  }
  if (!moves) flags.push(...jumps(w.shifts, t0, last.full.height));
  return flags;
}

/** Content that was already there is pushed up or down without a click. The browser itself measures this ("layout shift"). */
export function jumps(shifts: PageRead['shifts'], t0: number, height: number): Flag[] {
  return shifts.flatMap((s): Flag[] => {
    const big = s.moved.filter((m) => m.name && Math.abs(m.dy) >= 0.02 * height).sort((a, b) => Math.abs(b.dy) - Math.abs(a.dy))[0];
    if (!big || s.value < 0.01) return [];
    const ms = Math.max(0, Math.round(s.at - t0));
    return [{ flag: 'CONTENT_JUMPED', what: `"${big.name.slice(0, 60)}"${s.moved.length > 1 ? ` and ${s.moved.length - 1} more` : ''} jumped ${big.dy > 0 ? 'down' : 'up'} by ${Math.round(100 * Math.abs(big.dy) / height)}% of the window after it was already shown. Someone could click the wrong thing.`, from_ms: ms, to_ms: ms, at_the_end: false }];
  }).slice(0, 3);
}

function where(b: Box): string {
  const v = b.y + b.h / 2, x = b.x + b.w / 2;
  if (b.w * b.h > 0.5) return 'most of the page';
  return `${v < 0.33 ? 'top' : v > 0.66 ? 'bottom' : 'middle'}${b.w > 0.6 ? '' : x < 0.33 ? ' left' : x > 0.66 ? ' right' : ''}`;
}

/** Up to six pictures of the way to the final page, next to each other. A picture is only readable when the page was the
 * same before and after it, so that Vortex knew what to hide. All others become large blocks of colour. */
export function strip(w: Watched): { img: Image; times: number[]; blurred: number } | null {
  const picks: Frame[] = [], last = w.frames.at(-1);
  for (const f of w.frames) if (!picks.length || motion(picks.at(-1)!, f).share > 0.01) picks.push(f);
  if (last && picks.at(-1) !== last) picks.push(last);
  while (picks.length > 6) picks.splice(1 + picks.slice(1, -1).map((_f, i) => ({ i, gap: picks[i + 2].start - picks[i].start })).sort((a, b) => a.gap - b.gap)[0].i, 1);
  if (!picks.length || picks.some((f) => f.img.height !== picks[0].img.height)) return null;
  const gap = 6, fw = picks[0].img.width, h = picks[0].img.height, width = picks.length * (fw + gap) - gap, img: Image = { width, height: h, data: new Uint8Array(width * h * 4).fill(255) };
  let blurred = 0;
  picks.forEach((f, k) => {
    const pic = { ...f.img, data: Uint8Array.from(f.img.data) }, s = f.img.width / f.full.width;
    if (f.before && words(f.before) === words(f.after)) paintOver(pic, [...privateBoxes(f.before.nodes, maskNodes(f.before.nodes)), ...f.before.foreign].map((b) => ({ x: b.x * s, y: b.y * s, w: b.w * s, h: b.h * s })), 2);
    else { mosaic(pic, Math.round(fw / 12)); blurred++; }
    for (let y = 0; y < h; y++) img.data.set(pic.data.subarray(y * fw * 4, (y + 1) * fw * 4), (y * width + k * (fw + gap)) * 4);
  });
  return { img, times: picks.map((f) => f.start), blurred };
}

function mosaic(img: Image, block: number): void {
  for (let by = 0; by < img.height; by += block) for (let bx = 0; bx < img.width; bx += block) {
    const sum = [0, 0, 0]; let n = 0;
    const each = (f: (i: number) => void) => { for (let y = by; y < Math.min(img.height, by + block); y++) for (let x = bx; x < Math.min(img.width, bx + block); x++) f((y * img.width + x) * 4); };
    each((i) => { for (let c = 0; c < 3; c++) sum[c] += img.data[i + c]; n++; });
    each((i) => { for (let c = 0; c < 3; c++) img.data[i + c] = sum[c] / n; });
  }
}
