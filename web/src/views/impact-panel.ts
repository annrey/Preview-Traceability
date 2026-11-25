import { isRecord, nodeCaption, nodeColor } from '../graph';
import { loadImpact } from '../impact';
import { esc } from '../inspector';
import { state } from '../state';
import { wire } from './detail';
import { impactPanel, ui } from '../shell';

export function clearImpact() {
  ui.impactRequest?.abort();
  ui.impactNode = undefined;
  impactPanel.hidden = true;
  impactPanel.replaceChildren();
}

export function renderImpactControl() {
  const node = state.version.nodes.find(n => n.id === state.selected);
  if (ui.impactNode === node) return;
  clearImpact();
  if (!node || isRecord(node)) return;
  ui.impactNode = node;
  impactPanel.hidden = false;
  impactPanel.innerHTML = `<button type="button" id="find-dependents">Find dependents</button>
    <span class="muted">of ${esc(nodeCaption(node))}</span>
    <p id="impact-status" class="muted" role="status"></p>
    <div id="impact-results"></div>`;
  const button = impactPanel.querySelector<HTMLButtonElement>('#find-dependents')!;
  const status = impactPanel.querySelector<HTMLElement>('#impact-status')!;
  const results = impactPanel.querySelector<HTMLElement>('#impact-results')!;
  const snapshot = state.version;
  button.onclick = async () => {
    ui.impactRequest?.abort();
    const request = (ui.impactRequest = new AbortController());
    const live = () => !request.signal.aborted && results.isConnected;
    results.replaceChildren();
    status.textContent = 'Finding dependents in this snapshot…';
    try {
      const impact = await loadImpact(snapshot.id, node.id, request.signal, state.bundleSha256);
      if (!live()) return;
      const byId = new Map(snapshot.nodes.map(item => [item.id, item]));
      if (impact.items.some(item => !byId.has(item.id))) throw new Error('Dependency response contains objects outside this snapshot.');
      status.textContent = impact.items.length
        ? `Showing ${impact.items.length} of ${impact.total} potential structural dependents within ${impact.maxHops} hops.`
        : `No structural dependents found within ${impact.maxHops} hops in this snapshot.`;
      results.innerHTML = `<p class="muted">Follows recorded incoming logic links. This does not show which objects changed or what caused a change.</p>
        <div class="path">${impact.items.map(item => `<button type="button" data-node="${esc(item.id)}">
          <i class="dot" style="background:${nodeColor(byId.get(item.id)!)}"></i><span class="node-btn-label">${esc(item.label)}</span>
          <span class="node-btn-kind">${esc(item.kind)} · ${item.hops} ${item.hops === 1 ? 'hop' : 'hops'}</span>
        </button>`).join('')}</div>
        ${impact.candidates.length ? `<h3>Unconfirmed candidates (${impact.candidatesTotal})</h3>
          <p class="muted">Linked only by an inferred, unresolved, or stale edge. Not counted as dependents and not traced further.</p>
          <div class="path">${impact.candidates.map(item => `<button type="button" data-node="${esc(item.id)}">
            <i class="dot" style="background:${nodeColor(byId.get(item.id)!)}"></i><span class="node-btn-label">${esc(item.label)}</span>
            <span class="node-btn-kind">${esc(item.kind)} · ${item.hops} ${item.hops === 1 ? 'hop' : 'hops'}</span>
          </button>`).join('')}</div>` : ''}`;
      wire();
    } catch (error) {
      if (live()) status.textContent = error instanceof Error ? error.message : 'Dependency lookup unavailable.';
    }
  };
}
