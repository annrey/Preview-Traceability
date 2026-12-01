// How a drawn graph is read: which kinds are actually on screen, whether
// the drawing is the neighborhood or the whole snapshot. A kind that is
// not drawn is omitted. Comparison snapshot identity stays in compare.ts.

export type KindCount = { kind: string; count: number };

export function kindCounts(nodes: readonly { kind: string }[]): KindCount[] {
  const counts = new Map<string, number>();
  for (const node of nodes) counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1);
  return [...counts.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

export function scopeLine(input: {
  shownNodes: number;
  snapshotNodes: number;
  shownEdges: number;
  limited: boolean;
}): string {
  const objects = input.shownNodes === input.snapshotNodes
    ? countPhrase(input.shownNodes, 'object', 'objects')
    : `${input.shownNodes} of ${input.snapshotNodes} objects`;
  const reach = input.limited || input.shownNodes !== input.snapshotNodes ? 'Neighborhood' : 'Whole snapshot';
  const outside = input.limited ? ' · more outside this view' : '';
  return `${reach} · ${objects} · ${countPhrase(input.shownEdges, 'link', 'links')}${outside}`;
}

export function recordCountLabel(count: number | null): string {
  if (count === null) return 'No object selected';
  return count === 1 ? '1 supporting record' : `${count} supporting records`;
}

function countPhrase(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
