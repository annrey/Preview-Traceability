// A short reading of one selected object: what it is, the services it
// depends on directly, and the records attached to it. A second hop is
// not a sentence. An unconfirmed link is named as unconfirmed.

import { explicitNodeLinks } from './canvas.ts';
import { edgeState, nodeCaption, type Edge, type Node, type Version } from './graph.ts';

export type ReadingRole = 'object' | 'dependency' | 'record';
export type ReadingBasis = 'confirmed' | 'declared' | 'unverified' | 'receipt';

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
  const lines: ReadingLine[] = [{
    role: 'object',
    text: node.status === 'missing'
      ? `${name} is a ${place} marked missing in this snapshot.`
      : /cause is unknown/i.test(node.description ?? '')
        ? `${name} is the ${place} in view. The cause is unknown.`
        : `${name} is the ${place} in view.`,
    confirmed: node.status !== 'missing' && !/cause is unknown/i.test(node.description ?? ''),
    basis: node.status !== 'missing' && !/cause is unknown/i.test(node.description ?? '') ? 'confirmed' : 'unverified',
  }];
  const { incoming, outgoing } = explicitNodeLinks(version, objectId);
  for (const edge of outgoing) {
    if (!LOGIC.has(edge.type)) continue;
    lines.push(dependencyLine(name, edge, caption(byId, edge.to), byId));
  }
  const seen = new Set<string>();
  for (const edge of [...outgoing, ...incoming]) {
    if (!RECORD.has(edge.type)) continue;
    const key = `${edge.from}|${edge.to}|${edge.type}|${edgeState(edge)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(recordLine(name, edge, objectId, caption(byId, edge.from === objectId ? edge.to : edge.from), byId));
  }
  return lines;
}

function caption(byId: Map<string, { label: string; contextLabel?: string }>, id: string): string {
  const node = byId.get(id);
  return node ? nodeCaption(node) : id;
}

function receiptCovers(edge: Edge, byId: Map<string, Node>): boolean {
  return [edge.from, edge.to].some(id => Boolean(byId.get(id)?.check?.observed.trim()));
}

export function showsUnverified(edge: Edge, nodes: readonly Node[]): boolean {
  return linkBasis(edge, new Map(nodes.map(node => [node.id, node]))) === 'unverified';
}

function linkBasis(edge: Edge, byId: Map<string, Node>): ReadingBasis {
  const state = edgeState(edge);
  if (state === 'confirmed') return 'confirmed';
  if (state === 'declared') return 'declared';
  if (receiptCovers(edge, byId)) return 'receipt';
  return 'unverified';
}

function linkClause(edge: Edge, byId: Map<string, Node>): string {
  const basis = linkBasis(edge, byId);
  if (basis === 'confirmed') return 'The link is confirmed.';
  if (basis === 'declared') return 'The link is declared.';
  if (basis === 'receipt') return 'A test receipt is recorded. The link is not confirmed.';
  return '未验证';
}

function dependencyLine(name: string, edge: Edge, other: string, byId: Map<string, Node>): ReadingLine {
  const verb = edge.type === 'calls' ? 'calls' : edge.type === 'readsFrom' ? 'reads' : 'depends on';
  const basis = linkBasis(edge, byId);
  return {
    role: 'dependency',
    text: `${name} ${verb} ${other}. ${linkClause(edge, byId)}`,
    confirmed: basis === 'confirmed',
    basis,
  };
}

function recordLine(name: string, edge: Edge, objectId: string, other: string, byId: Map<string, Node>): ReadingLine {
  const outward = edge.from === objectId;
  const basis = linkBasis(edge, byId);
  const text = edge.type === 'affects'
    ? outward
      ? `${name} affects ${other}. ${linkClause(edge, byId)}`
      : `${other} affects ${name}. ${linkClause(edge, byId)}`
    : `${other} is a record on ${name}. ${linkClause(edge, byId)}`;
  return { role: 'record', text, confirmed: basis === 'confirmed', basis };
}
