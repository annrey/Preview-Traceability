// A short reading of one selected object: what it is, the services it
// depends on directly, and the records attached to it. A second hop is
// not a sentence. An unconfirmed link is named as unconfirmed.

import { explicitNodeLinks } from './canvas.ts';
import { edgeState, isUnconfirmedEdge, nodeCaption, type Edge, type Version } from './graph.ts';

export type ReadingRole = 'object' | 'dependency' | 'record';

export type ReadingLine = {
  role: ReadingRole;
  text: string;
  confirmed: boolean;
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

function linkClause(edge: Edge): string {
  return isUnconfirmedEdge(edge) ? 'The link is not confirmed.' : 'The link is confirmed.';
}

function dependencyLine(name: string, edge: Edge, other: string): ReadingLine {
  const verb = edge.type === 'calls' ? 'calls' : edge.type === 'readsFrom' ? 'reads' : 'depends on';
  return {
    role: 'dependency',
    text: `${name} ${verb} ${other}. ${linkClause(edge)}`,
    confirmed: !isUnconfirmedEdge(edge),
  };
}

function recordLine(name: string, edge: Edge, objectId: string, other: string): ReadingLine {
  const outward = edge.from === objectId;
  const text = edge.type === 'affects'
    ? outward
      ? `${name} affects ${other}. ${linkClause(edge)}`
      : `${other} affects ${name}. ${linkClause(edge)}`
    : `${other} is a record on ${name}. ${linkClause(edge)}`;
  return { role: 'record', text, confirmed: !isUnconfirmedEdge(edge) };
}
