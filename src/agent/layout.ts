// Looks for faults that a person would see on one page: overlapping, cut-off, crooked, covered or missing elements and
// images that did not load. Fixed rules on what the browser measures. Each finding says how sure it is.
import { inWindow, type Box, type PageNode, type PageRead } from './collect';
import type { Image } from './png';

export type ProblemKind = 'overlap' | 'cut_off' | 'misaligned' | 'covered' | 'missing' | 'broken_image';
export interface Problem { kind: ProblemKind; sure: 'yes' | 'maybe'; nodes: PageNode[]; what: string; box: Box | null }
export interface Expected { by: 'test_id' | 'name' | 'text'; value: string }

const right = (b: Box) => b.x + b.w, bottom = (b: Box) => b.y + b.h, area = (b: Box) => Math.max(0, b.w) * Math.max(0, b.h);
const common = (a: Box, b: Box): Box => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, w: Math.max(0, Math.min(right(a), right(b)) - x), h: Math.max(0, Math.min(bottom(a), bottom(b)) - y) }; };
const CONTROL = new Set(['button', 'link', 'field', 'check', 'select']);

export function checkPage(page: PageRead, name: (n: PageNode) => string, expected: Expected[] = []): Problem[] {
  const { nodes, size, scroll } = page, out: Problem[] = [];
  const parents = (n: PageNode) => { const list: PageNode[] = []; for (let p = n.parentId; p !== null; p = nodes[p].parentId) list.push(nodes[p]); return list; };
  /** Boxes of a few pixels hold words for screen readers only. */
  const shown = nodes.filter((n) => n.rect.w >= 6 && n.rect.h >= 6 && right(n.rect) > 2 && bottom(n.rect) + scroll.y > 2);
  const add = (kind: ProblemKind, sure: 'yes' | 'maybe', list: PageNode[], what: string, box: Box | null = list[0]?.rect ?? null) => out.push({ kind, sure, nodes: list, what, box });
  const related = (a: PageNode, b: PageNode) => parents(a).includes(b) || parents(b).includes(a);
  const together = (a: PageNode, b: PageNode) => a.frame === b.frame && a.scroller === b.scroller && a.fixed === b.fixed && levelOf(a) === levelOf(b);
  /** A button that is placed freely still belongs to the level around it. */
  const levelOf = (n: PageNode) => (CONTROL.has(n.kind) && n.layer === n.id ? n.parentId === null ? null : nodes[n.parentId].layer : n.layer);

  // ---- text on text: where the letters are, not the boxes around them
  const texts = shown.filter((n) => n.ink && n.text);
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const a = texts[i], b = texts[j], both = common(a.ink!, b.ink!);
    // Lines of text may touch: the box of a letter is higher than the letter.
    if (both.w < 4 || both.h < 4 || both.h < 0.35 * Math.min(a.ink!.h, b.ink!.h) || related(a, b) || !together(a, b)) continue;
    add('overlap', 'yes', [a, b], `"${name(a)}" and "${name(b)}" are written on top of each other.`, both);
  }
  // ---- a control on another control
  const controls = shown.filter((n) => CONTROL.has(n.kind) && !parents(n).some((p) => CONTROL.has(p.kind)));
  for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
    const a = controls[i], b = controls[j], both = common(a.rect, b.rect);
    if (both.w < 4 || both.h < 4 || related(a, b) || !together(a, b) || area(both) < 0.15 * Math.min(area(a.rect), area(b.rect))) continue;
    // A small button inside a field ("show password", "clear") belongs there, and so does a link that fills its card.
    const small = area(a.rect) < area(b.rect) ? a : b, big = small === a ? b : a;
    if (area(both) > 0.95 * area(small.rect) && (big.kind === 'field' || area(big.rect) > 4 * area(small.rect))) continue;
    add('overlap', 'maybe', [a, b], `"${name(a)}" and "${name(b)}" lie on top of each other (${Math.round(100 * area(both) / area(small.rect))}% of the smaller one).`, both);
  }

  // ---- cut off
  if (scroll.width > size.width + 3) {
    const wide = shown.filter((n) => n.frame === 0 && !n.fixed && n.scroller === null && right(n.rect) + scroll.x > size.width + 3).sort((a, b) => right(b.rect) - right(a.rect) || area(a.rect) - area(b.rect))[0];
    add('cut_off', 'yes', wide ? [wide] : [], `The page is ${scroll.width - size.width} pixels wider than the window, so a part is only seen by scrolling sideways${wide ? `. "${name(wide)}" goes furthest to the right` : ''}.`);
  }
  for (const n of shown) {
    const r = n.rect, words = !!n.text || CONTROL.has(n.kind);
    if (words && n.scroller === null && (r.x + scroll.x < -3 && right(r) > 8)) { add('cut_off', 'yes', [n], `"${name(n)}" goes ${Math.round(-r.x - scroll.x)} pixels past the left edge of the page.`); continue; }
    if (words && n.fixed && n.layer !== n.id && (right(r) > size.width + 3 && r.x < size.width - 8 || bottom(r) > size.height + 3 && r.y < size.height - 8) && n.scroller === null) { add('cut_off', 'maybe', [n], `"${name(n)}" is fixed to the window and goes past its edge, so a part of it can never be seen.`); continue; }
    if (!n.text || !(n.cut.x || n.cut.y)) continue;
    if (n.cut.dots) add('cut_off', 'maybe', [n], `The text "${name(n)}" is shortened with dots, so a part of it is missing.`);
    else add('cut_off', 'yes', [n], `The text "${name(n)}" does not fit into its box, so a part of it is not shown.`);
  }

  // ---- crooked: one of several similar elements stands a little out of line
  const groups = new Map<string, PageNode[]>();
  const put = (key: string, n: PageNode) => groups.set(key, [...(groups.get(key) ?? []), n]);
  for (const n of shown) {
    if (n.parentId !== null) put(`in ${n.parentId} ${n.tag} ${n.kind}`, n);
    if (n.kind === 'button' && n.name) put(`like ${n.frame} ${n.tag} ${n.name}`, n); // "Add to cart" in every card
  }
  const crooked = new Set<number>();
  /** Cards in a grid stand in several lines. Elements whose edges are close belong to one line. */
  const linesOf = (list: PageNode[], at: (b: Box) => number) => list.slice().sort((a, b) => at(a.rect) - at(b.rect)).reduce<PageNode[][]>((out, n) => { const l = out.at(-1), p = l?.at(-1); if (p && at(n.rect) - at(p.rect) <= 24) l!.push(n); else out.push([n]); return out; }, []);
  for (const group of groups.values()) {
    if (group.length < 3) continue;
    for (const { edge, at, along, len } of [
      { edge: 'left', at: (b: Box) => b.x, along: (b: Box) => b.y, len: (b: Box) => b.w }, { edge: 'top', at: (b: Box) => b.y, along: (b: Box) => b.x, len: (b: Box) => b.h }]) for (const row of linesOf(group, at)) {
      if (row.length < 3) continue;
      if (new Set(row.map((n) => Math.round(along(n.rect)))).size !== row.length) continue; // not one line of elements
      const values = row.map((n) => at(n.rect)).sort((x, y) => x - y), mid = values[Math.floor(values.length / 2)], off = row.filter((n) => Math.abs(at(n.rect) - mid) > 1.5);
      if (off.length !== 1) continue;
      const o = off[0], d = at(o.rect) - mid, others = row.filter((n) => n !== o), centre = (n: PageNode) => at(n.rect) + len(n.rect) / 2;
      if (crooked.has(o.id) || Math.abs(d) < 2 || Math.abs(d) > 24) continue;
      if (!others.every((n) => Math.abs(n.rect.h - o.rect.h) <= 0.25 * Math.max(n.rect.h, o.rect.h))) continue; // a heading between lines of small text is not one of them
      if (others.every((n) => Math.abs(centre(n) - centre(o)) <= 1.5) || others.every((n) => Math.abs(at(n.rect) + len(n.rect) - at(o.rect) - len(o.rect)) <= 1.5)) continue; // centred, or lined up at the other edge
      crooked.add(o.id);
      add('misaligned', row.length >= 4 ? 'yes' : 'maybe', [o], `"${name(o)}" stands ${Math.round(Math.abs(d))} pixels too far ${edge === 'left' ? (d > 0 ? 'right' : 'left') : d > 0 ? 'down' : 'up'}, compared with the ${others.length} similar elements in the same ${edge === 'left' ? 'column' : 'row'}.`);
    }
  }

  // ---- covered: a click would hit something else
  const atTop = scroll.y <= 2, atEnd = scroll.y + size.height >= scroll.height - 2;
  for (const n of shown) {
    if (!n.under || !CONTROL.has(n.kind) || n.disabled || parents(n).some((p) => CONTROL.has(p.kind))) continue;
    const top = nodes.find((m) => m.tid === n.under!.tid && m.frame === n.frame), layer = top && top.layer !== null ? nodes[top.layer] : top;
    const chain = top ? [top, ...parents(top)] : [];
    // A dialog, an open menu or a loading layer covers the page on purpose.
    if (chain.some((p) => /^(?:dialog|alertdialog|menu|listbox|tooltip|progressbar)$/.test(p.role ?? '') || p.loading) || layer && area(common(layer.rect, { x: 0, y: 0, w: size.width, h: size.height })) > 0.4 * size.width * size.height) continue;
    if (n.under.fixed && !n.fixed) {
      // Scrolling frees it, unless the page is at its end.
      const low = n.rect.y + n.rect.h / 2 > size.height / 2;
      if (!(low ? atEnd : atTop) || n.scroller !== null) continue;
    }
    add('covered', n.scroller === null ? 'yes' : 'maybe', [n], `"${name(n)}" lies under "${(top && name(top)) || 'another element'}", so a click on its middle does not reach it.`);
  }

  // ---- images that did not load
  for (const n of nodes) if (n.image === 'broken' && (n.rect.w >= 8 || n.name)) add('broken_image', 'yes', [n], `The image "${name(n)}" did not load.`);

  // ---- expected, but not there
  const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  for (const e of expected) {
    const want = squeeze(e.value), has = (n: PageNode) => (e.by === 'test_id' ? n.testId === e.value : e.by === 'name' ? squeeze(n.name || n.text) === want : squeeze(`${n.text} ${n.name} ${n.value}`).includes(want));
    const found = nodes.filter(has);
    if (!found.length) add('missing', 'yes', [], `There is nothing with the ${e.by.replace('_', ' ')} "${e.value}" on this page.`);
    else if (!found.some((n) => inWindow({ rect: { ...n.rect, y: n.rect.y + scroll.y } }, { width: Math.max(size.width, scroll.width), height: scroll.height }))) add('missing', 'yes', found.slice(0, 1), `"${e.value}" exists, but it lies outside the page, where nobody can see it.`);
  }
  return out;
}

/** Frames around the problems, drawn into the picture. */
export function outline(img: Image, boxes: Box[]): void {
  const t = Math.max(2, Math.round(img.width / 420));
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x) - t), y0 = Math.max(0, Math.floor(b.y) - t), x1 = Math.min(img.width, Math.ceil(right(b)) + t), y1 = Math.min(img.height, Math.ceil(bottom(b)) + t);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (x >= x0 + t && x < x1 - t && y >= y0 + t && y < y1 - t) continue;
      const i = (y * img.width + x) * 4;
      img.data[i] = 230; img.data[i + 1] = 0; img.data[i + 2] = 40; img.data[i + 3] = 255;
    }
  }
}
