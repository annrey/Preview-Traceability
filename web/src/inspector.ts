// Inspector detail panel — pure derivation and markup for the selected
// object's detail card and its incoming/outgoing link lists. main.ts owns
// the DOM writes and event wiring.

import { candidates, edgeStateLabel, isRecord, isUnconfirmedEdge, nodeCaption, nodeColor, sourceLabel, trace, type Edge, type Node, type Version } from './graph.ts';
import { explicitNodeLinks } from './canvas.ts';

export const esc = (s: unknown = '') => (typeof s === 'string' ? s : '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export const unconfirmedLinkSentence = 'An unresolved, inferred, or stale link is not proof.';

function storedNote(edge: Edge): string | undefined {
  const note = edge.confirmation?.note;
  if (typeof note !== 'string') return;
  const trimmed = note.replace(/^\s+|\s+$/g, '');
  return trimmed || undefined;
}

function unconfirmedNotice(edges: Edge[], tag: 'small' | 'p'): string {
  if (!edges.some(isUnconfirmedEdge)) return '';
  switch (tag) {
    case 'small':
      return `<small>${unconfirmedLinkSentence}</small>`;
    case 'p':
      return `<p class="muted">${unconfirmedLinkSentence}</p>`;
    default: {
      const unexpected: never = tag;
      return unexpected;
    }
  }
}

export type DetailView = {
  versionId: string;
  node: Node;
  caption: string;
  evidenceSelection: boolean;
  sourceHint: string;
  records: Node[];
  missing: boolean;
  links: Node[];
  recordContext: Node[];
  dependencies: Node[];
  candidates: Node[];
  incoming: Edge[];
  outgoing: Edge[];
  byId: Map<string, Node>;
};

export function detailView(version: Version, selected: string): DetailView | null {
  const node = version.nodes.find(n => n.id === selected);
  if (!node) return null;
  const evidenceSelection = isRecord(node);
  // One locator rule across the workbench — the same predicate the
  // Rust index and path query apply.
  const sourceHint = sourceLabel(node) ?? '';
  const evidencePath = trace(version.edges, node.id, 'evidence', evidenceSelection);
  const logicPath = trace(version.edges, node.id, 'logic');
  const records = evidenceSelection ? [node] : version.nodes.filter(n => n.id !== node.id && isRecord(n) && evidencePath.has(n.id));
  // A completed check record is evidence content in its own right: a
  // recorded method/expected/observed triple, never a computed verdict.
  // A check counts as evidence content only when it ran: revision matching
  // this snapshot and an observed result. An identified-but-unrun check
  // (blank observed) must not close the evidence gap.
  const hasContent = (n: Node) => n.status !== 'missing' && ((typeof n.content === 'string' && !!n.content.trim()) || (n.check?.revision === version.id && !!n.check.observed.trim()));
  const missing = node.status === 'missing' || records.length === 0 || !records.some(hasContent) || records.some(n => n.status === 'missing' || (n.kind === 'evidence' && !hasContent(n)));
  const links = version.nodes.filter(n => n.id !== node.id && evidencePath.has(n.id) && (evidenceSelection ? !isRecord(n) : n.kind === 'decision'));
  const contextPath = evidenceSelection ? trace(version.edges, node.id, 'evidence') : new Map<string, number>();
  const recordContext = version.nodes.filter(n => n.id !== node.id && isRecord(n) && (contextPath.has(n.id) || evidencePath.has(n.id)));
  const dependencies = version.nodes.filter(n => n.id !== node.id && logicPath.has(n.id));
  const candidateIds = evidenceSelection ? new Set<string>() : candidates(version.edges, logicPath, 'logic');
  const { incoming, outgoing } = explicitNodeLinks(version, node.id);
  return {
    versionId: version.id,
    node, caption: nodeCaption(node), evidenceSelection, sourceHint, records, missing, links,
    recordContext, dependencies,
    candidates: version.nodes.filter(n => candidateIds.has(n.id)),
    incoming, outgoing,
    byId: new Map(version.nodes.map(item => [item.id, item])),
  };
}

export function detailMarkup(view: DetailView, nodeButton: (n: Node) => string, pinned: (id: string) => boolean): string {
  const { node, evidenceSelection, sourceHint, records, missing, links, recordContext, dependencies, candidates } = view;
  const frontend = view.node.kind === 'target' || view.node.kind === 'component';
  const composition = view.node.pluginData && Object.keys(view.node.pluginData).length
    ? Object.entries(view.node.pluginData).map(([key, value]) => `<div class="channel-row"><code>${esc(key)}=${esc(value)}</code></div>`).join('')
    : '<p class="muted">No spacing, color, or asset composition is recorded on this object.</p>';
  return `
    <section class="inspect-frontend"><h3>Frontend</h3>
      <p>${frontend ? 'Surface object.' : 'Not a frontend surface.'} <code>${esc(view.node.kind)}</code></p>
      ${composition}
    </section>
    <section class="inspect-backend"><h3>Backend logic</h3>
    <p class="description">${esc(node.description || 'No description provided for this node.')}</p>
    ${!evidenceSelection && sourceHint ? `<p class="source">Recorded source: ${esc(sourceHint)}</p>` : ''}
    ${node.codeLinks?.length ? `<div class="channel-block"><h3>Recorded code links</h3><p class="muted">Source presence is not checked in this view.</p>${node.codeLinks.map(l => `<div class="channel-row"><code>${esc(l.path)} :: ${esc(l.symbol)}</code>${l.language || l.revision ? ` <small>${esc([l.language, l.revision ? `rev ${l.revision}` : ''].filter(Boolean).join(' · '))}</small>` : ''}</div>`).join('')}</div>` : ''}
    ${node.pluginData && Object.keys(node.pluginData).length ? `<div class="channel-block"><h3>Adapter data</h3>${Object.entries(node.pluginData).map(([key, value]) => `<div class="channel-row"><code>${esc(key)}=${esc(value)}</code></div>`).join('')}</div>` : ''}
    <div class="status ${missing ? 'warning' : ''}">${missing ? '◌ Evidence gap detected' : '✓ Supporting records available'}<small>${missing ? 'Missing records are not inferred or fabricated.' : 'Linked records are not independently verified.'}</small>${unconfirmedNotice([...view.incoming, ...view.outgoing], 'small')}</div>
    <h3>${evidenceSelection ? 'Selected development record' : 'Supporting evidence'}</h3>
    ${records.map(n => `<article class="record ${n.status === 'missing' ? 'missing' : ''}"><button type="button" class="record-link" data-node="${esc(n.id)}"><i class="dot" style="background:${nodeColor(n)}"></i> ${esc(n.label)} <span>${esc(n.kind)} · ↗</span></button><div class="source">${esc(sourceLabel(n) ?? 'SOURCE NOT PROVIDED')}</div><p>${esc(n.content || n.description || (n.check ? '' : 'Evidence content is missing from this snapshot.'))}</p>${n.check ? `<div class="check-record"><h4>Check · rev ${esc(n.check.revision)} · ${esc(n.check.method)}</h4><p><strong>Expected:</strong> ${esc(n.check.expected)}</p><p><strong>Observed:</strong> ${n.check.observed.trim() ? esc(n.check.observed) : '<em>Not run</em> — this check was identified but its execution did not occur.'}</p><small>Recorded as supplied — not a computed verdict.${n.check.revision !== view.versionId ? ` Applies to rev ${esc(n.check.revision)}, not this snapshot — it does not close this snapshot's evidence gap.` : ''}</small></div>` : n.kind === 'evidence' ? '<div class="check-record no-check"><small>No verification check recorded.</small></div>' : ''}<code>${esc(n.id)}</code></article>`).join('') || '<div class="empty-inline">No development records reachable from this node.</div>'}
    <h3>${evidenceSelection ? 'Affected targets · reverse trace' : 'Decision path'}</h3>
    <div class="path">${links.map(nodeButton).join('') || '<p class="muted">No linked records in this snapshot.</p>'}</div>
    ${evidenceSelection && recordContext.length ? `<h3>Linked development records</h3><div class="path">${recordContext.map(nodeButton).join('')}</div>` : ''}
    ${!evidenceSelection ? `<h3>Logical dependencies</h3><div class="path">${dependencies.map(nodeButton).join('') || '<p class="muted">No linked dependencies in this snapshot.</p>'}</div>` : ''}
    ${candidates.length ? `<h3>Candidate links · unconfirmed</h3><p class="muted">Only an inferred, unresolved, or stale link exists — not counted as dependencies.</p><div class="path">${candidates.map(nodeButton).join('')}</div>` : ''}
    ${pinned(node.id) ? '<p class="local-pin-reference"><strong>Local pin.</strong> Kept with the board notes. Not a graph link or development evidence.</p>' : ''}
    </section>
  `;
}

export function linksMarkup(view: DetailView, writable = false): string {
  const linkRow = (id: string, edge: Edge) => {
    const stored = storedNote(edge);
    const confirm = writable && isUnconfirmedEdge(edge)
      ? `<button type="button" class="confirm-edge" data-snapshot="${esc(view.versionId)}" data-from="${esc(edge.from)}" data-to="${esc(edge.to)}" data-type="${esc(edge.type)}">Confirm this link</button>`
      : '';
    return `<div class="link-row"><button type="button" data-node="${esc(id)}">
    <span class="node-btn-label">${esc(nodeCaption(view.byId.get(id) ?? { label: id }))}</span><span class="node-btn-kind">${esc(`${edge.type}${edgeStateLabel(edge)}`)}</span></button>${stored ? `<p class="link-note">${esc(stored)}</p>` : ''}${confirm}</div>`;
  };
  const edges = [...view.incoming, ...view.outgoing];
  const canConfirm = writable && edges.some(isUnconfirmedEdge);
  const confirmNote = canConfirm
    ? `<p class="muted">Confirming writes this one link into the served bundle for snapshot <code>${esc(view.versionId)}</code>. The file digest changes. A finding saved earlier stays bound to the bytes it was exported against.</p>`
    : '';
  return `
    ${confirmNote}
    ${unconfirmedNotice(edges, 'p')}
    <h3>Incoming links (${view.incoming.length})</h3>
    <div class="path">${view.incoming.map(edge => linkRow(edge.from, edge)).join('') || '<p class="muted">No explicit incoming links.</p>'}</div>
    <h3>Outgoing links (${view.outgoing.length})</h3>
    <div class="path">${view.outgoing.map(edge => linkRow(edge.to, edge)).join('') || '<p class="muted">No explicit outgoing links.</p>'}</div>
  `;
}
