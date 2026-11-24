import './style.css';
import { bundleSha256Hex } from './finding';
import { esc } from './inspector';
import { type Bundle, type InspectorTab, type ViewMode, state } from './state';
import { renderAssembly } from './views/assembly';
import { renderBottomDock } from './views/dock';
import { pathQuery } from './views/paths';
import { canRunAssembly, detail, setInspectorOpen, setInspectorTab, setNodesDrawerOpen, setRuntimePopoverOpen, toggleNodesBtn, viewer } from './shell';
import { renderView } from './views/view';

document.querySelector<HTMLButtonElement>('#close-inspector')!.onclick = () => setInspectorOpen(false);
toggleNodesBtn.onclick = () => setNodesDrawerOpen(!state.nodesDrawerOpen);
document.querySelector<HTMLButtonElement>('#close-nodes')!.onclick = () => setNodesDrawerOpen(false);

document.querySelectorAll<HTMLButtonElement>('[data-inspector-tab]').forEach(btn => {
  btn.onclick = () => setInspectorTab(btn.dataset.inspectorTab as InspectorTab);
});

window.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if ((state.mode === 'html' || state.mode === 'space') && state.canvasTool === 'mark') {
    state.canvasTool = 'select';
    renderBottomDock();
    if (canRunAssembly()) renderAssembly();
    return;
  }
  if (state.runtimePopoverOpen) setRuntimePopoverOpen(false);
  else if (state.nodesDrawerOpen) setNodesDrawerOpen(false);
  else if (state.inspectorOpen) setInspectorOpen(false);
});

document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b => {
  b.onclick = () => {
    state.mode = b.dataset.mode as ViewMode;
    void renderView();
  };
});

document.querySelector<HTMLSelectElement>('#version')!.onchange = e => {
  if (!state.bundle) return;
  state.pathResult = null; pathQuery.invalidate();
  state.version = state.bundle.versions.find(v => v.id === (e.target as HTMLSelectElement).value)!;
  if (!state.version.nodes.some(n => n.id === state.selected)) state.selected = state.version.nodes.find(n => n.kind === 'target')?.id || '';
  void renderView();
};

async function init() {
  try {
    const response = await fetch('/api/bundle', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // The Rust server hashes the raw bundle bytes once and ships the
    // digest, so the exported finding binds to the exact file a
    // receiver validates against. Standalone Vite dev serves no
    // header; fall back to hashing in the browser there.
    const headerDigest = response.headers.get('X-Bundle-Sha256');
    const text = await response.text();
    const loaded: Bundle = JSON.parse(text);
    state.bundleSha256 = headerDigest && /^[0-9a-f]{64}$/.test(headerDigest)
      ? headerDigest
      : await bundleSha256Hex(new TextEncoder().encode(text)).catch(() => undefined);
    if (loaded?.schemaVersion !== 1 || !Array.isArray(loaded.versions) || !loaded.versions.length) {
      throw new Error('Expected schemaVersion 1 with nonempty versions');
    }
    state.bundle = loaded;
    state.previewMode = response.headers.get('X-Preview-Mode');
    state.version = state.bundle.versions.find(v => v.id === 'v2') ?? state.bundle.versions[0];
    const select = document.querySelector<HTMLSelectElement>('#version')!;
    select.innerHTML = state.bundle.versions.map(v => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('');
    select.value = state.version.id;
    await renderView();
  } catch (e) {
    viewer.innerHTML = `<div class="artboard-stage"><div class="artboard-card empty-card"><h2>Bundle could not be loaded</h2><p>${esc(String(e))}</p><p>Check the local bundle server and reload. No synthetic evidence has been substituted.</p></div></div>`;
    detail.textContent = 'No data loaded.';
  }
}

void init();
