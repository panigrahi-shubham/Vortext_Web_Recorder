import type { PageNode, PageRead } from '../../src/agent/collect';

export type Spec = Partial<PageNode> & { at?: [number, number, number, number]; in?: number };
/** Builds a page: each entry is an element, `in` is the position of its parent. */
export function nodesOf(...specs: Spec[]): PageNode[] {
  const nodes = specs.map((s, id): PageNode => {
    const { at = [0, 0, 100, 30], in: parent, ...rest } = s, rect = { x: at[0], y: at[1], w: at[2], h: at[3] };
    return {
      id, parentId: parent ?? null, childIds: [], frame: 0, tid: id + 1, kind: 'text', tag: 'div', role: null, name: '', text: '', value: '', filled: false, placeholder: '', testId: '', code: '', href: '', secret: false, disabled: false, checked: null,
      expanded: null, selected: null, options: [], image: null, loading: false, rect, ink: rest.text ? rect : null, cut: { x: false, y: false, dots: false }, fixed: false, scroller: null, layer: null, under: null, form: null, submit: false, opaque: false, ...rest,
    };
  });
  for (const n of nodes) if (n.parentId !== null) nodes[n.parentId].childIds.push(n.id);
  return nodes;
}
export const pageOf = (nodes: PageNode[], more: Partial<PageRead> = {}): PageRead => ({ url: 'http://shop.test/', title: 'T', size: { width: 1000, height: 800 }, scroll: { x: 0, y: 0, width: 1000, height: 800 }, nodes, frames: [], foreign: [], more: 0, shifts: [], ...more });
