// A short reading of one selected object: what it is, the services it
// depends on directly, and the records attached to it. A second hop is
// not a sentence. An unconfirmed link is named as unconfirmed.

import { explicitNodeLinks } from './canvas.ts';
import { edgeState, nodeCaption, type Edge, type Version } from './graph.ts';

export type ReadingRole = 'object' | 'dependency' | 'record';
export type ReadingBasis = 'confirmed' | 'declared' | 'unconfirmed';

export type ReadingLine = {
  role: ReadingRole;
  text: string;
  confirmed: boolean;
  basis: ReadingBasis;
};

const LOGIC = new Set(['dependsOn', 'calls', 'readsFrom']);
const RECORD = new Set(['supportedBy', 'derivedFrom', 'documentedBy', 'recordedIn', 'performedBy', 'affects']);

export function objectReading(version: Version, objectId: string): ReadingLine[] {
  const node = version.nodes.find(item => item.id === objectId);
  if (!node) return [];
  const byId = new Map(version.nodes.map(item => [item.id, item]));
  const name = nodeCaption(node);
  const place = node.kind === 'target' || node.kind === 'component' ? 'surface object' : node.kind;
  const known = node.status !== 'missing' && !/cause is unknown/i.test(node.description ?? '');
  const lines: ReadingLine[] = [{
    role: 'object',
    text: node.status === 'missing'
      ? `${name} is a ${place} marked missing in this snapshot.`
      : /cause is unknown/i.test(node.description ?? '')
        ? `${name} is the ${place} in view. The cause is unknown.`
        : `${name} is the ${place} in view.`,
    confirmed: known,
    basis: known ? 'confirmed' : 'unconfirmed',
  }];
  const { incoming, outgoing } = explicitNodeLinks(version, objectId);
  for (const edge of outgoing) {
    if (!LOGIC.has(edge.type)) continue;
    lines.push(dependencyLine(name, edge, caption(byId, edge.to)));
  }
  const seen = new Set<string>();
  for (const edge of [...outgoing, ...incoming]) {
    if (!RECORD.has(edge.type)) continue;
    const key = `${edge.from}|${edge.to}|${edge.type}|${edgeState(edge)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(recordLine(name, edge, objectId, caption(byId, edge.from === objectId ? edge.to : edge.from)));
  }
  return lines;
}

function caption(byId: Map<string, { label: string; contextLabel?: string }>, id: string): string {
  const node = byId.get(id);
  return node ? nodeCaption(node) : id;
}

function linkBasis(edge: Edge): ReadingBasis {
  const state = edgeState(edge);
  if (state === 'confirmed') return 'confirmed';
  if (state === 'declared') return 'declared';
  return 'unconfirmed';
}

function linkClause(edge: Edge): string {
  const basis = linkBasis(edge);
  if (basis === 'confirmed') return 'The link is confirmed.';
  if (basis === 'declared') return 'The link is declared.';
  return 'The link is not confirmed.';
}

function dependencyLine(name: string, edge: Edge, other: string): ReadingLine {
  const verb = edge.type === 'calls' ? 'calls' : edge.type === 'readsFrom' ? 'reads' : 'depends on';
  const basis = linkBasis(edge);
  return {
    role: 'dependency',
    text: `${name} ${verb} ${other}. ${linkClause(edge)}`,
    confirmed: basis === 'confirmed',
    basis,
  };
}

function recordLine(name: string, edge: Edge, objectId: string, other: string): ReadingLine {
  const outward = edge.from === objectId;
  const text = edge.type === 'affects'
    ? outward
      ? `${name} affects ${other}. ${linkClause(edge)}`
      : `${other} affects ${name}. ${linkClause(edge)}`
    : `${other} is a record on ${name}. ${linkClause(edge)}`;
  const basis = linkBasis(edge);
  return { role: 'record', text, confirmed: basis === 'confirmed', basis };
}
