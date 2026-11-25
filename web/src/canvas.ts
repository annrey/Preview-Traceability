import { edgeState } from './graph.ts';
import type { Edge, Version } from './graph';

export type CanvasTool = 'use' | 'select' | 'mark' | 'hand';

export function resolveCanvasIntent(tool: CanvasTool, runnable: boolean): 'run' | 'select' | 'mark' | 'pan' {
  return tool === 'use' ? (runnable ? 'run' : 'select') : tool === 'hand' ? 'pan' : tool;
}

const compare = (first: string, second: string) => first < second ? -1 : first > second ? 1 : 0;

export function explicitNodeLinks(version: Version, nodeId: string): {incoming: Edge[]; outgoing: Edge[]} {
  const known = new Set(version.nodes.map(node => node.id));
  const incoming: Edge[] = [];
  const outgoing: Edge[] = [];
  if (!known.has(nodeId)) return { incoming, outgoing };

  // Duplicate edges for one (from, to, type) collapse to the most confirmed
  // state, so the result never depends on the bundle's edge order.
  // Total order over states, so even ties between unconfirmed duplicates
  // resolve the same way regardless of the bundle's edge order.
  const rank = (edge: Edge) =>
    ({ confirmed: 0, declared: 1, unresolved: 2, stale: 3, inferred: 4 })[edgeState(edge)];
  const best = new Map<string, Edge>();
  for (const edge of version.edges) {
    const { from, to, type } = edge;
    if ((from !== nodeId && to !== nodeId) || !known.has(from) || !known.has(to)) continue;
    const key = JSON.stringify([from, to, type]);
    const current = best.get(key);
    if (!current || rank(edge) < rank(current)) best.set(key, edge);
  }
  for (const edge of best.values()) {
    if (edge.from === nodeId) outgoing.push(edge);
    if (edge.to === nodeId) incoming.push(edge);
  }

  incoming.sort((a, b) => compare(a.from, b.from) || compare(a.type, b.type));
  outgoing.sort((a, b) => compare(a.to, b.to) || compare(a.type, b.type));
  return { incoming, outgoing };
}
