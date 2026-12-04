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
    ? `<p>${name} recorded source: ${esc(typeof node.source === 'string' ? node.source : JSON.stringify(node.source))}</p>`
    : '';
  const links = (node.codeLinks ?? []).map(link => `<p>${name} recorded code link: ${esc(link.path)} :: ${esc(link.symbol)}${link.language || link.revision ? ` (${esc([link.language, link.revision ? `rev ${link.revision}` : ''].filter(Boolean).join(', '))})` : ''}</p>`).join('');
  return source + links;
}

function foundMarkup(version: Version, result: PathResult): string {
  const nodes = catalog(version, result);
  const chain = result.nodes.map(node => pathEndpointMarkup(nodes, node.id)).join(' → calls → ');
  const notes = result.edges.flatMap(edge => typeof edge.note === 'string' && edge.note
    ? [`<li>${pathEndpointMarkup(nodes, edge.from)} → ${pathEndpointMarkup(nodes, edge.to)}: ${esc(edge.note)}</li>`] : []);
  return `<strong>Declared calls path · ${result.edges.length} hop(s)</strong><p>${chain}</p>${notes.length ? `<ul>${notes.join('')}</ul>` : ''}${result.nodes.map(node => anchorMarkup(node, nodes)).join('')}<p>${result.gaps.map(gap => gapMarkup(gap, nodes)).join(' · ')}</p><p>Source links are recorded, not checked here. This is not proof of execution or causality.</p>`;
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
  const scope = result.maxHops === 1 ? 'No direct call found (1 hop)' : `No declared calls path found within ${result.maxHops} hops`;
  return `${scope} from ${pathEndpointMarkup(version.nodes, result.fromId)} to ${pathEndpointMarkup(version.nodes, result.toId)}.${list}${candidates}<p>Longer paths were not checked. Unconfirmed candidates do not count as a declared path.</p>`;
}

export function pathStatusMarkup(version: Version, selected: string, result: PathResult | null): string {
  if (!result) return 'Select a destination to query the local bundle.';
  switch (result.status) {
    case 'found':
      return foundMarkup(version, result);
    case 'inferred_only':
      return `Within ${result.maxHops} hop(s), reaching this destination would require at least one unconfirmed link. No declared path was found.`;
    case 'no_path':
      return noPathMarkup(version, selected, result);
    default: {
      const unexpected: never = result.status;
      return unexpected;
    }
  }
}
