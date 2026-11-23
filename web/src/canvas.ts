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

  const seen = new Set<string>();
  for (const edge of version.edges) {
    const { from, to, type } = edge;
    if ((from !== nodeId && to !== nodeId) || !known.has(from) || !known.has(to)) continue;
    const key = JSON.stringify([from, to, type]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (from === nodeId) outgoing.push(edge);
    if (to === nodeId) incoming.push(edge);
  }

  incoming.sort((a, b) => compare(a.from, b.from) || compare(a.type, b.type));
  outgoing.sort((a, b) => compare(a.to, b.to) || compare(a.type, b.type));
  return { incoming, outgoing };
}
