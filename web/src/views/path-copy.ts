import { explicitNodeLinks } from '../canvas.ts';
import { isUnconfirmedEdge, nodeCaption, type Node, type Version } from '../graph.ts';
import { esc } from '../inspector.ts';
import type { PathResult } from '../path-query.ts';

export function pathEndpointMarkup(nodes: Pick<Node, 'id' | 'label' | 'contextLabel'>[], id: string): string {
  const node = nodes.find(item => item.id === id);
  if (!node) return `<code>${esc(id)}</code>`;
  return `${esc(nodeCaption(node))} <code>${esc(id)}</code>`;
}

function catalog(version: Version, result: PathResult): Node[] {
  const byId = new Map(result.nodes.map(node => [node.id, node]));
  for (const node of version.nodes) byId.set(node.id, node);
  return [...byId.values()];
}

function gapWords(kind: string): string {
  if (kind === 'supporting_evidence_not_assessed') return 'Supporting evidence was not assessed.';
  if (kind === 'source_not_provided') return 'No source is recorded.';
  return kind;
}

function gapMarkup(gap: PathResult['gaps'][number], nodes: Node[]): string {
  const sentence = esc(gapWords(gap.kind));
  return gap.nodeId ? `${pathEndpointMarkup(nodes, gap.nodeId)}: ${sentence}` : sentence;
}

function anchorMarkup(node: Node, nodes: Node[]): string {
  const name = pathEndpointMarkup(nodes, node.id);
  const source = node.source != null
    ? `<p>${name} source: ${esc(typeof node.source === 'string' ? node.source : JSON.stringify(node.source))}</p>`
    : '';
  const links = (node.codeLinks ?? []).map(link => `<p>${name} code link: ${esc(link.path)} :: ${esc(link.symbol)}${link.language || link.revision ? ` (${esc([link.language, link.revision ? `rev ${link.revision}` : ''].filter(Boolean).join(', '))})` : ''}</p>`).join('');
  return source + links;
}

function foundMarkup(version: Version, result: PathResult): string {
  const nodes = catalog(version, result);
  return `<strong>Declared calls path</strong><p>${pathEndpointMarkup(nodes, result.fromId)} → calls → ${pathEndpointMarkup(nodes, result.toId)}</p>${result.nodes.map(node => anchorMarkup(node, nodes)).join('')}<p>${result.gaps.map(gap => gapMarkup(gap, nodes)).join(' · ')}</p><p>Declared links do not verify source authenticity or causality.</p>`;
}

function noPathMarkup(version: Version, selected: string, result: PathResult): string {
  const links = explicitNodeLinks(version, selected);
  const confirmed = [
    ...links.outgoing.filter(edge => !isUnconfirmedEdge(edge)).map(edge => `${pathEndpointMarkup(version.nodes, edge.to)} (${esc(edge.type)})`),
    ...links.incoming.filter(edge => !isUnconfirmedEdge(edge)).map(edge => `${pathEndpointMarkup(version.nodes, edge.from)} (${esc(edge.type)}, incoming)`),
  ];
  const unconfirmed = links.outgoing.filter(isUnconfirmedEdge).length + links.incoming.filter(isUnconfirmedEdge).length;
  const list = confirmed.length
    ? `<p>Confirmed direct links on the selected object: ${confirmed.join(' · ')}</p>`
    : '<p>The selected object has no confirmed direct links in this snapshot.</p>';
  const candidates = unconfirmed ? `<p>${unconfirmed} unconfirmed candidate link(s) exist — not counted as confirmed.</p>` : '';
  return `No direct call found (1 hop) from ${pathEndpointMarkup(version.nodes, result.fromId)} to ${pathEndpointMarkup(version.nodes, result.toId)}.${list}${candidates}<p>Unconfirmed candidates are never counted as a path.</p>`;
}

export function pathStatusMarkup(version: Version, selected: string, result: PathResult | null): string {
  if (!result) return 'Select a destination to query the local bundle.';
  switch (result.status) {
    case 'found':
      return foundMarkup(version, result);
    case 'inferred_only':
      return 'Only unconfirmed calls edges exist; none is confirmed.';
    case 'no_path':
      return noPathMarkup(version, selected, result);
    default: {
      const unexpected: never = result.status;
      return unexpected;
    }
  }
}
