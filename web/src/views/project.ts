import { nodeCaption } from '../graph';
import { esc } from '../inspector';
import { loadProjectIndex } from '../project-index';
import { state } from '../state';
import { choose } from './selection-actions';
import { inspectLogic } from './assembly';
import { ui, viewer } from '../shell';

export function renderProjectMap() {
  viewer.innerHTML = `<div class="artboard-stage">
    <section class="project-map" aria-label="Project search">
      <form id="project-search">
        <label><span class="sr-only">Search project objects</span><input name="q" type="search" value="${esc(ui.projectQuery)}" placeholder="Search label, ID, or source…"></label>
        <button type="submit">Search</button>
        <button type="button" id="project-logic">2D Logic ↗</button>
      </form>
      <p id="project-status" class="muted" role="status"></p>
      <div id="project-results"></div>
    </section>
  </div>`;
  const form = viewer.querySelector<HTMLFormElement>('#project-search')!;
  const input = form.querySelector<HTMLInputElement>('input')!;
  const status = viewer.querySelector<HTMLParagraphElement>('#project-status')!;
  const results = viewer.querySelector<HTMLDivElement>('#project-results')!;
  const logic = viewer.querySelector<HTMLButtonElement>('#project-logic')!;
  logic.disabled = !state.selected;
  logic.onclick = inspectLogic;
  const snapshotId = state.version.id;
  const ids = new Set(state.version.nodes.map(node => node.id));
  async function search(query: string) {
    ui.projectRequest?.abort();
    const request = (ui.projectRequest = new AbortController());
    const live = () => !request.signal.aborted && results.isConnected;
    results.replaceChildren();
    status.textContent = 'Loading project index…';
    try {
      const data = await loadProjectIndex(snapshotId, query, request.signal, state.bundleSha256);
      if (!live()) return;
      if (data.items.some(item => !ids.has(item.id))) throw new Error('Project index contains objects outside the selected snapshot.');
      if (!data.items.length) {
        status.textContent = data.query ? 'No matching objects. Clear search for overview.' : 'No indexed objects in this snapshot.';
        return;
      }
      status.textContent = (data.query ? 'Search results: ' : 'Snapshot overview: ') + data.items.length + ' of ' + data.total + ' objects';
      const groups = new Map<string, typeof data.items>();
      for (const item of data.items) {
        const g = groups.get(item.kind);
        if (g) g.push(item);
        else groups.set(item.kind, [item]);
      }
      results.innerHTML = Array.from(groups, ([kind, items]) => `<section><h3>${esc(kind)}</h3>
        <div class="project-items">${items.map(item => `<button type="button" data-node="${esc(item.id)}">
          <strong>${esc(nodeCaption(item))}</strong><code>${esc(item.id)}</code>
          ${item.source ? `<small>${esc(item.source)}</small>` : ''}</button>`).join('')}</div></section>`).join('');
      if (state.selected) choose(state.selected, false);
    } catch (error) {
      if (live()) status.textContent = error instanceof Error ? error.message : 'Project index unavailable.';
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    ui.projectQuery = input.value;
    void search(ui.projectQuery);
  };
  void search(ui.projectQuery);
}
