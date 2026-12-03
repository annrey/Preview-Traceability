import { edgeGroup, edgeState } from './graph.ts';
import { cardCodeAnchors, cardFacts, type ReviewCard } from './review-card.ts';

const LIMIT = 6;
type RetestState = 'missing-counterpart' | 'missing' | 'declared-only';

export function reviewWalkthrough(card: Pick<ReviewCard, 'after'>) {
  const { node, version } = card.after;
  const facts = cardFacts(card.after);
  const retest: RetestState = !node ? 'missing-counterpart'
    : facts.checks.some(({ check }) => check.observed.trim() !== '') ? 'declared-only' : 'missing';
  if (!node) return { retest, relations: [], omitted: 0, anchors: [] };
  const byId = new Map<string, (typeof version.nodes)[number] | null>();
  for (const n of version.nodes) byId.set(n.id, byId.has(n.id) ? null : n);
  const seen = new Set<string>();
  const relations = [];
  let omitted = 0;
  for (const edge of version.edges) {
    if (edge?.from !== node.id || edgeGroup(edge) !== 'logic') continue;
    const target = byId.get(edge.to);
    if (!target || target === node) continue;
    const state = edgeState(edge);
    if (!['declared','confirmed','inferred','unresolved','stale'].includes(state)) continue;
    const key = JSON.stringify([edge.to, edge.type, state]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (relations.length >= LIMIT) { omitted++; continue; }
    const anchors = state === 'declared' || state === 'confirmed'
      ? cardCodeAnchors(target).slice(0, 2)
      : [];
    relations.push({ state, type: edge.type, label: target.label || target.id, anchors });
  }
  return { retest, relations, omitted, anchors: facts.code.slice(0, 3) };
}
