import './style.css';
import { loadProjectIndex } from './project-index';
import { loadImpact } from './impact';
import { explicitNodeLinks, resolveCanvasIntent, type CanvasTool } from './canvas';
import { hotspotPercent, readCapture } from './capture';
import { bundleSha256Hex, createFinding, type FindingAnchor, type FindingInput } from './finding';
import { assemble, fixtureCore, isAssemblySnapshot, type AssemblyRun, type Cell } from './assembly';
import { candidates, displayContextLabel, diffVersions, edgeColor, edgeGroup, edgeState, edgeStateLabel, group, isUnconfirmedEdge, isRecord, neighborhood, nodeCaption, nodeColor, sourceLabel, trace, type Edge, type GraphFilter, type Node, type Version } from './graph';
import type { CameraPreset, Scene3DController } from './scene3d';
import { createSpace, type SpaceDiff, type SpaceHandle, type SpaceOptions } from './space';
import { createPathQuery, loadPath, pathGraph, sameEdge, type PathResult } from './path-query';

type BundleVersion = Version & { capture?: unknown };
type Bundle = { schemaVersion: number; versions: BundleVersion[] };
type InspectorTab = 'overview' | 'links' | 'finding';

const esc = (s: unknown = '') => (typeof s === 'string' ? s : '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

let bundle: Bundle;
let bundleSha256: string | undefined;
let version: BundleVersion;
let selected = '';
let pathResult: PathResult | null = null;
let mode = 'space';
let spaceHandle: SpaceHandle | undefined, spaceCompare = '', tourIndex = -1, tourSteps: { id: string; title: string; detail: string }[] = [], protoObserver: ResizeObserver | undefined;
let filter: GraphFilter = 'all';
let previewMode: string | null = null;
let canvasTool: CanvasTool = 'use';
let activeCamPreset: CameraPreset = 'hero';
let inspectorOpen = false;
let inspectorTab: InspectorTab = 'overview';
let nodesDrawerOpen = false;
let runtimePopoverOpen = false;
let scene3D: Scene3DController | undefined;

const canvasPins = new Map<string, Set<string>>();
const pinned = (id: string) => canvasPins.get(version.id)?.has(id) ?? false;

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <div class="studio-shell">
    <main id="viewer" class="canvas-stage" aria-label="Workspace canvas"></main>

    <div class="hud-layer" aria-label="Workspace controls">
      <div class="hud-pill hud-top-left">
        <span class="status-dot" id="mode-dot" aria-hidden="true"></span>
        <span class="badge" id="mode-badge">LOCAL</span>
        <span class="hud-sep" aria-hidden="true"></span>
        <label class="snapshot-picker">
          <span class="sr-only">Snapshot</span>
          <select id="version" aria-label="Select snapshot"></select>
        </label>
      </div>

      <nav class="hud-pill hud-top-center" aria-label="Preview format">
        <button type="button" data-mode="space" class="active">3D Space</button>
        <button type="button" data-mode="html">Preview</button>
        <button type="button" data-mode="logic">2D Logic</button>
        <button type="button" data-mode="context">3D Context</button>
        <button type="button" data-mode="flow">Flow</button>
        <button type="button" data-mode="project">Project Map</button>
      </nav>

      <div class="hud-pill hud-top-right">
        <button type="button" id="toggle-nodes" class="hud-btn" aria-expanded="false" aria-controls="nodes-drawer" aria-label="Nodes" title="Nodes">
          <svg class="hud-icon" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M1.5 3h9M1.5 6h9M1.5 9h6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/></svg>
          <span class="hud-btn-label">Nodes</span>
        </button>
        <span class="hud-sep" aria-hidden="true"></span>
        <button type="button" id="toggle-inspector" class="hud-btn" aria-expanded="false" aria-controls="inspector" aria-label="Details" title="Details">
          <svg class="hud-icon" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><circle cx="6" cy="6" r="4.7" stroke="currentColor" stroke-width="1.2" fill="none"/><path d="M6 5.6v2.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="6" cy="3.3" r="0.9" fill="currentColor"/></svg>
          <span id="inspector-trigger-label" class="hud-btn-label">Details</span>
          <span id="count" class="count-pill">00</span>
        </button>
      </div>

      <div id="bottom-dock" class="hud-pill hud-bottom-dock" role="toolbar" aria-label="Canvas tools"></div>
    </div>

    <section id="runtime-popover" class="runtime-observations runtime-popover" aria-label="Runtime observations" aria-live="polite" hidden></section>

    <section id="nodes-drawer" class="floating-drawer nodes-drawer" aria-label="Nodes and relationships" hidden>
      <div class="drawer-head">
        <span class="eyebrow">Snapshot index</span>
        <button type="button" id="close-nodes" class="icon-btn" aria-label="Close nodes panel">×</button>
      </div>
      <div class="drawer-scroll">
        <div id="targets" class="target-list" aria-label="Accessible graph node selection"></div>
        <div id="graph-relationships"></div>
      </div>
    </section>

    <aside id="inspector" class="floating-drawer inspector-drawer" aria-label="Evidence inspector" hidden>
      <div class="inspector-top">
        <div id="inspector-header" class="inspector-heading"></div>
        <button type="button" id="close-inspector" class="icon-btn" aria-label="Close details panel">×</button>
      </div>
      <div class="inspector-tabs" role="tablist" aria-label="Inspector sections">
        <button type="button" role="tab" data-inspector-tab="overview" aria-selected="true">Overview</button>
        <button type="button" role="tab" data-inspector-tab="links" aria-selected="false">Links</button>
        <button type="button" role="tab" data-inspector-tab="finding" aria-selected="false">Finding</button>
      </div>
      <div class="inspector-body">
        <div id="detail" data-tab-panel="overview" aria-live="polite" tabindex="-1">Loading local bundle…</div>
        <div id="links-pane" data-tab-panel="links" tabindex="-1" hidden>
          <section id="impact-panel" aria-label="Reverse dependencies" hidden></section>
          <div id="direct-links-mount"></div>
        </div>
        <section id="finding-editor" data-tab-panel="finding" aria-label="Finding editor" hidden></section>
      </div>
    </aside>
  </div>
`;

const viewer = document.querySelector<HTMLDivElement>('#viewer')!;
const bottomDock = document.querySelector<HTMLDivElement>('#bottom-dock')!;
const runtimePopover = document.querySelector<HTMLElement>('#runtime-popover')!;
const inspectorEl = document.querySelector<HTMLElement>('#inspector')!;
const inspectorHeader = document.querySelector<HTMLDivElement>('#inspector-header')!;
const detail = document.querySelector<HTMLDivElement>('#detail')!;
const linksPane = document.querySelector<HTMLDivElement>('#links-pane')!;
const directLinksMount = document.querySelector<HTMLDivElement>('#direct-links-mount')!;
const findingEditor = document.querySelector<HTMLElement>('#finding-editor')!;
const impactPanel = document.querySelector<HTMLElement>('#impact-panel')!;
const nodesDrawer = document.querySelector<HTMLElement>('#nodes-drawer')!;
const toggleInspectorBtn = document.querySelector<HTMLButtonElement>('#toggle-inspector')!;
const toggleNodesBtn = document.querySelector<HTMLButtonElement>('#toggle-nodes')!;
const inspectorTriggerLabel = document.querySelector<HTMLSpanElement>('#inspector-trigger-label')!;

const runs = new Map<string, AssemblyRun>();
const canRunAssembly = () => version.capture == null && isAssemblySnapshot(previewMode, version);
const currentRun = () => (canRunAssembly() ? runs.get(version.id) : undefined);
let runNumber = 0;

const findingFields = ['title', 'reproduction', 'expected', 'actual'] as const;
type FindingDraft = { input: FindingInput; runId?: string; candidateId?: string };
const findingDrafts = new WeakMap<Bundle, Map<string, FindingDraft>>();
let renderedFindingKey = '';

function setInspectorOpen(open: boolean) {
  inspectorOpen = open;
  inspectorEl.hidden = !open;
  toggleInspectorBtn.setAttribute('aria-expanded', String(open));
  toggleInspectorBtn.classList.toggle('active', open);
}

function setInspectorTab(tab: InspectorTab) {
  inspectorTab = tab;
  document.querySelectorAll<HTMLButtonElement>('[data-inspector-tab]').forEach(btn => {
    const active = btn.dataset.inspectorTab === tab;
    btn.setAttribute('aria-selected', String(active));
    btn.classList.toggle('active', active);
  });
  detail.hidden = tab !== 'overview';
  linksPane.hidden = tab !== 'links';
  findingEditor.hidden = tab !== 'finding' || !selected;
}

function setNodesDrawerOpen(open: boolean) {
  nodesDrawerOpen = open;
  nodesDrawer.hidden = !open;
  toggleNodesBtn.setAttribute('aria-expanded', String(open));
  toggleNodesBtn.classList.toggle('active', open);
}

function setRuntimePopoverOpen(open: boolean) {
  runtimePopoverOpen = open && canRunAssembly() && (mode === 'logic' || mode === 'context');
  runtimePopover.hidden = !runtimePopoverOpen;
  const chip = document.querySelector<HTMLButtonElement>('#dock-runtime-chip');
  if (chip) {
    chip.setAttribute('aria-expanded', String(runtimePopoverOpen));
    chip.classList.toggle('active', runtimePopoverOpen);
  }
}

toggleInspectorBtn.onclick = () => setInspectorOpen(!inspectorOpen);
document.querySelector<HTMLButtonElement>('#close-inspector')!.onclick = () => setInspectorOpen(false);
toggleNodesBtn.onclick = () => setNodesDrawerOpen(!nodesDrawerOpen);
document.querySelector<HTMLButtonElement>('#close-nodes')!.onclick = () => setNodesDrawerOpen(false);

document.querySelectorAll<HTMLButtonElement>('[data-inspector-tab]').forEach(btn => {
  btn.onclick = () => setInspectorTab(btn.dataset.inspectorTab as InspectorTab);
});

window.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if ((mode === 'html' || mode === 'space') && canvasTool === 'mark') {
    canvasTool = 'select';
    renderBottomDock();
    if (canRunAssembly()) renderAssembly();
    return;
  }
  if (runtimePopoverOpen) setRuntimePopoverOpen(false);
  else if (nodesDrawerOpen) setNodesDrawerOpen(false);
  else if (inspectorOpen) setInspectorOpen(false);
});

function renderFinding() {
  const node = version.nodes.find(n => n.id === selected);
  if (!node) {
    findingEditor.innerHTML = '<p class="muted">Select an object to log a finding.</p>';
    renderedFindingKey = '';
    setInspectorTab(inspectorTab);
    return;
  }
  const snapshotId = version.id;
  const run = currentRun();
  const draftKey = JSON.stringify([snapshotId, node.id]);
  const renderKey = JSON.stringify([draftKey, run?.id]);
  if (renderedFindingKey === renderKey) {
    setInspectorTab(inspectorTab);
    return;
  }
  renderedFindingKey = renderKey;
  let drafts = findingDrafts.get(bundle);
  if (!drafts) {
    drafts = new Map();
    findingDrafts.set(bundle, drafts);
  }
  const draft = drafts.get(draftKey) ?? { input: { title: '', reproduction: '', expected: '', actual: '' } };
  drafts.set(draftKey, draft);
  if (draft.runId !== run?.id) {
    delete draft.runId;
    delete draft.candidateId;
  }
  const labels = ['Title', 'Steps to reproduce', 'Expected result', 'Actual result'];
  findingEditor.innerHTML = `<div class="finding-card">
    <p class="finding-anchor"><strong>${esc(nodeCaption(node))}</strong><code>${esc(snapshotId)} / ${esc(node.id)}</code></p>
    <p class="muted">Drafts stay in this page until reload. Nothing is uploaded.</p>
    ${bundleSha256 ? '' : '<p class="finding-unbound warning">The bundle digest is unavailable, so this finding cannot be bound to the exact bundle bytes. A reviewer will not be able to verify it was logged against this bundle.</p>'}
    <form>
      ${findingFields.map((key, i) => `<label>${labels[i]}
        ${key === 'title' ? `<input name="${key}" required>` : `<textarea name="${key}" rows="2" required></textarea>`}
      </label>`).join('')}
      ${run ? `<label>Local runtime reference <select name="run"><option value="">None</option><option value="${esc(run.id)}">${esc(run.id)}</option></select></label>
      <label>Candidate (optional) <select name="candidate"><option value="">None</option>${run.observations.map(({ candidate }) => `<option value="${esc(candidate.id)}">Candidate ${esc(candidate.id)}</option>`).join('')}</select></label>
      <p class="muted">Runtime references do not create a development evidence link.</p>` : ''}
      <button type="submit">Download finding JSON</button>
      <p class="finding-status" role="status" aria-live="polite"></p>
    </form>
  </div>`;
  const form = findingEditor.querySelector('form')!;
  const status = form.querySelector<HTMLElement>('.finding-status')!;
  for (const key of findingFields) {
    const field = form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement;
    field.value = draft.input[key];
    field.oninput = () => {
      draft.input[key] = field.value;
      status.textContent = '';
    };
  }
  if (run) {
    const runField = form.elements.namedItem('run') as HTMLSelectElement;
    const candidateField = form.elements.namedItem('candidate') as HTMLSelectElement;
    runField.value = draft.runId ?? '';
    candidateField.value = draft.candidateId ?? '';
    candidateField.disabled = !draft.runId;
    runField.onchange = () => {
      draft.runId = runField.value === run.id ? run.id : undefined;
      candidateField.disabled = !draft.runId;
      if (!draft.runId) {
        draft.candidateId = undefined;
        candidateField.value = '';
      }
      status.textContent = '';
    };
    candidateField.onchange = () => {
      draft.candidateId = run.observations.some(o => o.candidate.id === candidateField.value) ? candidateField.value : undefined;
      status.textContent = '';
    };
  }
  form.onsubmit = event => {
    event.preventDefault();
    for (const key of findingFields) {
      draft.input[key] = (form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement).value;
    }
    const anchor: FindingAnchor = { snapshotId, objectId: node.id };
    if (bundleSha256) anchor.bundleSha256 = bundleSha256;
    if (run && draft.runId === run.id) {
      anchor.runId = run.id;
      if (draft.candidateId) anchor.candidateId = draft.candidateId;
    }
    try {
      const finding = createFinding(anchor, draft.input);
      const blob = new Blob([JSON.stringify(finding, null, 2) + '\n'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const download = document.createElement('a');
      download.href = url;
      download.download = `finding-${(snapshotId + '-' + node.id).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 90)}.json`;
      findingEditor.append(download);
      download.click();
      download.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = bundleSha256 ? 'Download requested. The draft is still in this page.' : 'Download requested without a bundle digest — the finding is not bound to this bundle.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not create the finding.';
    }
  };
  setInspectorTab(inspectorTab);
}

const cellsText = (cells: readonly Cell[]) => cells.map(([x, y]) => `[${x}, ${y}]`).join(', ');

function renderAssembly() {
  const board = document.querySelector('#assembly-board');
  const summary = document.querySelector('#runtime-observations');
  const run = currentRun();
  if (board) {
    const core = run?.core ?? fixtureCore;
    board.innerHTML = [0, 1, 2].map(x => {
      const placed = run?.installed?.cells.some(([cx, cy]) => x === cx && cy === 0);
      const isCore = core.some(([cx, cy]) => x === cx && cy === 0);
      return `<li class="${isCore ? 'core' : placed ? 'installed' : 'vacant'}"><strong>${isCore ? 'Core' : placed ? `Part ${run!.installed!.id}` : 'Empty'}</strong><code>[${x}, 0]</code></li>`;
    }).join('');
  }
  const summaryHtml = `<h3>Runtime observations</h3>
      ${run ? `<p><code>${esc(run.id)}</code> <span>${esc(version.label)}</span></p><ol>${run.observations.map(o => `<li><strong>Candidate ${esc(o.candidate.id)}:</strong> ${o.result === 'placed' ? 'Placed' : o.result === 'overlap' ? `Rejected: overlaps the core at ${cellsText(o.overlaps)}` : 'Rejected: no shared edge'} <code>${cellsText(o.candidate.cells)}</code></li>`).join('')}</ol>
      <p><strong>Occupied cells:</strong> <code>${cellsText(run.occupied)}</code></p>` : '<p>No run for this snapshot. Start Auto-assemble in the prototype.</p>'}
      <p class="runtime-disclaimer">Local execution only. Not linked to Codex or archived development evidence.</p>`;
  if (summary) summary.innerHTML = summaryHtml;
  runtimePopover.innerHTML = summaryHtml;
  const runtimeChip = document.querySelector<HTMLButtonElement>('#dock-runtime-chip');
  if (runtimeChip) {
    runtimeChip.textContent = run ? `Run ${run.id} · Part ${run.installed?.id ?? 'none'} ▾` : 'Runtime ▾';
    runtimeChip.classList.toggle('has-run', !!run);
  }
  const start = document.querySelector<HTMLButtonElement>('#run-assembly');
  const reset = document.querySelector<HTMLButtonElement>('#reset-assembly');
  if (start) {
    start.disabled = canvasTool === 'use' && !!run;
    start.classList.toggle('tool-inactive', canvasTool !== 'use');
    start.title = canvasTool === 'use' ? '' : 'Select or pin only — switch to Use to run';
  }
  if (reset) reset.disabled = canvasTool !== 'use' || !run;
}

function wireAssembly() {
  const start = document.querySelector<HTMLButtonElement>('#run-assembly')!;
  const reset = document.querySelector<HTMLButtonElement>('#reset-assembly')!;
  start.onclick = () => activateCanvas(start.dataset.node, () => {
    if (currentRun()) return;
    const id = `local-run-${String(++runNumber).padStart(3, '0')}`;
    runs.set(version.id, assemble(id, version.id));
    renderAssembly();
    renderFinding();
    reset.focus();
  });
  reset.onclick = () => activateCanvas(undefined, () => {
    if (!currentRun()) return;
    runs.delete(version.id);
    renderAssembly();
    renderFinding();
    start.focus();
  });
  const inspect = document.querySelector<HTMLButtonElement>('#inspect-logic')!;
  inspect.onclick = () => activateCanvas(inspect.dataset.node, () => {
    choose(inspect.dataset.node!, true);
    inspectLogic();
  });
  renderAssembly();
}

function activateCanvas(id?: string, action?: () => void) {
  if (mode !== 'html' && mode !== 'space') return;
  const intent = resolveCanvasIntent(canvasTool, !!action && canRunAssembly());
  if (intent === 'run') {
    action?.();
    return;
  }
  if (!id || !version.nodes.some(node => node.id === id)) return;
  if (intent === 'mark') {
    let pins = canvasPins.get(version.id);
    if (!pins) {
      pins = new Set();
      canvasPins.set(version.id, pins);
    }
    if (pins.has(id)) {
      pins.delete(id);
      choose(id, false);
      renderBottomDock();
      return;
    }
    pins.add(id);
  }
  choose(id, true);
  if (intent === 'mark') {
    renderBottomDock();
    setInspectorOpen(true);
    setInspectorTab('finding');
    findingEditor.querySelector<HTMLInputElement>('[name="title"]')?.focus();
  }
}

function renderBottomDock() {
  if (mode === 'html' || mode === 'space') {
    setRuntimePopoverOpen(false);
    const runnable = canRunAssembly();
    if (!runnable && canvasTool === 'use') canvasTool = 'select';
    const count = canvasPins.get(version.id)?.size ?? 0;
    const hint = (runnable ? '' : 'Read-only · ') + (canvasTool === 'use' ? 'Interact with prototype'
      : canvasTool === 'select' ? 'Inspect mapped object' : 'Pin & log finding');
    bottomDock.innerHTML = `
      <div class="dock-group" role="group" aria-label="Canvas tools">
        <button type="button" data-canvas-tool="use" ${!runnable ? 'disabled' : ''} aria-pressed="${canvasTool === 'use'}">Use</button>
        <button type="button" data-canvas-tool="select" aria-pressed="${canvasTool === 'select'}">Select</button>
        <button type="button" data-canvas-tool="mark" aria-pressed="${canvasTool === 'mark'}">Mark</button>
      </div>
      <span class="hud-sep" aria-hidden="true"></span>
      <span id="canvas-hint" class="dock-hint">${esc(hint)}</span>
      <span id="canvas-count" class="dock-pin-count" role="status">${count} ${count === 1 ? 'pin' : 'pins'}</span>
    `;
    bottomDock.querySelectorAll<HTMLButtonElement>('[data-canvas-tool]').forEach(btn => {
      btn.onclick = () => {
        if (btn.disabled) return;
        canvasTool = btn.dataset.canvasTool as CanvasTool;
        renderBottomDock();
        if (canRunAssembly()) renderAssembly();
      };
    });
    viewer.querySelectorAll<HTMLElement>('.canvas-pin-target').forEach(target =>
      target.classList.toggle('canvas-pinned', pinned(target.dataset.node!)));
    viewer.querySelectorAll<HTMLElement>('[data-canvas-action]').forEach(reflectSelection);
    return;
  }

  if (mode === 'logic' || mode === 'context') {
    const cameraButtons = mode === 'context' ? `
      <span class="hud-sep" aria-hidden="true"></span>
      <div class="dock-group" role="group" aria-label="3D camera presets">
        <button type="button" data-cam-preset="hero" aria-pressed="${activeCamPreset === 'hero'}">3D</button>
        <button type="button" data-cam-preset="top" aria-pressed="${activeCamPreset === 'top'}">Top</button>
        <button type="button" data-cam-preset="focus" aria-pressed="${activeCamPreset === 'focus'}">Focus</button>
      </div>
    ` : '';
    const runtimeBadge = canRunAssembly() ? `<span class="hud-sep" aria-hidden="true"></span><button type="button" id="dock-runtime-chip" class="dock-chip" aria-expanded="${runtimePopoverOpen}" aria-controls="runtime-popover"></button>` : '';
    bottomDock.innerHTML = `
      <label class="dock-select">
        <span>Filter</span>
        <select id="graph-filter" aria-label="Relationship filter">
          <option value="all">All</option>
          <option value="logic">Logic</option>
          <option value="evidence">Evidence</option>
        </select>
      </label>
      <span id="graph-scope" class="dock-hint"></span>
      ${cameraButtons}
      ${runtimeBadge}
    `;
    const select = bottomDock.querySelector<HTMLSelectElement>('#graph-filter')!;
    select.value = filter;
    select.onchange = () => {
      filter = select.value as GraphFilter;
      if (mode === 'logic') renderLogicMap();
      else {
        renderRelationships();
        scene3D?.rebuild(currentGraph(), selected, 'fit');
      }
      choose(selected, false);
    };
    bottomDock.querySelectorAll<HTMLButtonElement>('[data-cam-preset]').forEach(btn => {
      btn.onclick = () => {
        activeCamPreset = btn.dataset.camPreset as CameraPreset;
        scene3D?.setPreset(activeCamPreset);
        bottomDock.querySelectorAll<HTMLButtonElement>('[data-cam-preset]').forEach(other =>
          other.setAttribute('aria-pressed', String(other === btn)));
      };
    });
    const runtimeBtn = bottomDock.querySelector<HTMLButtonElement>('#dock-runtime-chip');
    if (runtimeBtn) runtimeBtn.onclick = () => setRuntimePopoverOpen(!runtimePopoverOpen);
    renderAssembly();
    setRuntimePopoverOpen(runtimePopoverOpen);
    return;
  }

  setRuntimePopoverOpen(false);

  bottomDock.innerHTML = `
    <div class="dock-legend">
      <span><i class="dot target"></i>Target</span>
      <span><i class="dot decision"></i>Decision</span>
      <span><i class="dot evidence"></i>Evidence</span>
    </div>
  `;
}

function renderCapture(mount: HTMLElement = viewer) {
  const capture = readCapture(version.capture, version.nodes);
  if (!capture) {
    mount.innerHTML = '<div class="artboard-stage"><div class="artboard-card empty-card">This capture is invalid. No image or hotspots are shown.</div></div>';
    return;
  }
  const nodes = new Map(version.nodes.map(node => [node.id, node]));
  const hotspots = capture.hotspots.map(box => ({ box, node: nodes.get(box.nodeId)! }));
  const contextual = hotspots.filter(({ node }) => displayContextLabel(node.contextLabel));
  mount.innerHTML = `<div class="artboard-stage">
    <div class="artboard-card capture-card">
      <p id="capture-status" class="capture-status" role="status">Captured frame · ${capture.hotspots.length ? 'Select a mapped region' : 'No mapped regions'}</p>
      <div id="capture-frame" style="aspect-ratio:${capture.width}/${capture.height}">
        <img id="capture-image" src="${capture.imageSrc}" alt="Stored screenshot of ${esc(version.label)}">
        ${hotspots.map(({ box, node }) => {
          const caption = esc(nodeCaption(node) + ' · ' + node.id);
          const { left, top, width, height } = hotspotPercent(box, capture);
          return `<button class="capture-hotspot canvas-pin-target" type="button" data-node="${esc(box.nodeId)}"
            aria-label="${caption}" title="${caption}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%"></button>`;
        }).join('')}
      </div>
      ${contextual.length ? `<div id="capture-captions" role="group" aria-label="Mapped objects">
        <span>Mapped</span>
        ${contextual.map(({ node }) => `<button type="button" data-node="${esc(node.id)}"
          aria-label="${esc(nodeCaption(node) + ' · ' + node.id)}">${esc(nodeCaption(node))}</button>`).join('')}
      </div>` : ''}
    </div>
  </div>`;
  const image = mount.querySelector<HTMLImageElement>('#capture-image')!;
  const showImageError = () => {
    if (!image.isConnected) return;
    mount.querySelector<HTMLElement>('#capture-frame')!.hidden = true;
    const captions = mount.querySelector<HTMLElement>('#capture-captions');
    if (captions) captions.hidden = true;
    mount.querySelector('#capture-status')!.textContent = 'The stored screenshot could not be decoded. No hotspots are shown.';
  };
  image.onerror = showImageError;
  if (image.complete && image.naturalWidth === 0) showImageError();
}

function reflectSelection(el: HTMLElement) {
  const actionOnly = el.dataset.canvasAction !== undefined && canvasTool === 'use';
  const active = !actionOnly && el.dataset.node === selected;
  el.classList.toggle('selected', active);
  if (actionOnly) el.removeAttribute('aria-pressed');
  else el.setAttribute('aria-pressed', String(active));
}

function choose(id: string, openDetails = false) {
  if (!version.nodes.some(node => node.id === id)) return;
  const changed = selected !== id;
  if (changed) { pathResult = null; pathQuery.invalidate(); }
  const source = document.activeElement?.closest('[data-node]');
  const fromLinks = !!source?.closest('#links-pane');
  const focusRegion = source?.closest('#viewer') ? viewer
    : source?.closest('#detail') ? detail
    : source?.closest('#nodes-drawer') ? nodesDrawer
    : undefined;
  selected = id;
  renderDetail();
  renderImpactControl();
  renderFinding();
  if (openDetails) setInspectorOpen(true);
  if (changed && mode === 'logic') renderLogicMap();
  if (changed && mode === 'context') {
    renderRelationships();
    activeCamPreset = 'focus';
    bottomDock.querySelectorAll<HTMLButtonElement>('[data-cam-preset]').forEach(b =>
      b.setAttribute('aria-pressed', String(b.dataset.camPreset === 'focus')));
    scene3D?.rebuild(currentGraph(), selected, 'focus');
  }
  if (changed && mode === 'space') {
    renderPathPanel();
    renderRelationships();
    spaceHandle?.update(spaceOptions());
    spaceHandle?.flyTo(selected);
  }
  document.querySelectorAll<HTMLElement>('[data-node]').forEach(reflectSelection);
  if (source && !source.isConnected && focusRegion) {
    Array.from(focusRegion.querySelectorAll<HTMLElement | SVGElement>('[data-node]')).find(el => el.dataset.node === id)?.focus();
  } else if (source && !source.isConnected && fromLinks) {
    if (inspectorTab === 'links' && !linksPane.hidden) linksPane.focus();
    else if (!detail.hidden) detail.focus();
  }
}

function wire() {
  document.querySelectorAll<HTMLElement>('[data-node]:not([data-canvas-action])').forEach(el => {
    el.onclick = () => ((mode === 'html' || mode === 'space') && viewer.contains(el) ? activateCanvas(el.dataset.node) : choose(el.dataset.node!, true));
  });
}

function inspectLogic() {
  document.querySelector<HTMLButtonElement>('[data-mode="logic"]')!.click();
  document.querySelector<HTMLSelectElement>('#graph-filter')?.focus();
}

const nodeButton = (node: Node) => `<button type="button" data-node="${esc(node.id)}" title="${esc(node.kind)}"><i class="dot" style="background:${nodeColor(node)}"></i><span class="node-btn-label">${esc(nodeCaption(node))}</span><span class="node-btn-kind">${esc(node.kind)}</span></button>`;

function renderDetail() {
  const node = version.nodes.find(n => n.id === selected);
  if (!node) {
    inspectorTriggerLabel.textContent = 'Details';
    toggleInspectorBtn.setAttribute('aria-label', 'Details');
    inspectorHeader.innerHTML = '<span class="eyebrow">No selection</span><h2>Select an object</h2>';
    detail.innerHTML = '<p class="muted">Select an element on the canvas to inspect its lineage.</p>';
    directLinksMount.innerHTML = '';
    return;
  }
  const evidenceSelection = isRecord(node);
  // One locator rule across the workbench — the same predicate the
  // Rust index and path query apply.
  const sourceHint = sourceLabel(node) ?? '';
  const evidencePath = trace(version.edges, node.id, 'evidence', evidenceSelection);
  const logicPath = trace(version.edges, node.id, 'logic');
  const records = evidenceSelection ? [node] : version.nodes.filter(n => n.id !== node.id && isRecord(n) && evidencePath.has(n.id));
  const hasContent = (n: Node) => n.status !== 'missing' && typeof n.content === 'string' && !!n.content.trim();
  const missing = node.status === 'missing' || records.length === 0 || !records.some(hasContent) || records.some(n => n.status === 'missing' || (n.kind === 'evidence' && !hasContent(n)));
  const links = version.nodes.filter(n => n.id !== node.id && evidencePath.has(n.id) && (evidenceSelection ? !isRecord(n) : n.kind === 'decision'));
  const contextPath = evidenceSelection ? trace(version.edges, node.id, 'evidence') : new Map<string, number>();
  const recordContext = version.nodes.filter(n => n.id !== node.id && isRecord(n) && (contextPath.has(n.id) || evidencePath.has(n.id)));
  const dependencies = version.nodes.filter(n => n.id !== node.id && logicPath.has(n.id));
  const candidateDeps = evidenceSelection ? new Set<string>() : candidates(version.edges, logicPath, 'logic');
  const { incoming, outgoing } = explicitNodeLinks(version, node.id);
  const byId = new Map(version.nodes.map(item => [item.id, item]));
  const linkButton = (id: string, type: string) => `<button type="button" data-node="${esc(id)}">
    <span class="node-btn-label">${esc(nodeCaption(byId.get(id) ?? { label: id }))}</span><span class="node-btn-kind">${esc(type)}</span></button>`;

  document.querySelector('#count')!.textContent = String(records.length).padStart(2, '0');
  const caption = nodeCaption(node);
  inspectorTriggerLabel.textContent = caption.length > 20 ? caption.slice(0, 19) + '…' : caption;
  toggleInspectorBtn.setAttribute('aria-label', `Details · ${inspectorTriggerLabel.textContent}`);
  inspectorHeader.innerHTML = `<span class="eyebrow"><i class="dot" style="background:${nodeColor(node)}"></i>${esc(node.kind)} · ${esc(version.label)}</span><h2>${esc(caption)}</h2><code>${esc(node.id)}</code>`;

  detail.innerHTML = `
    <p class="description">${esc(node.description || 'No description provided for this node.')}</p>
    ${!evidenceSelection && sourceHint ? `<p class="source">Source: ${esc(sourceHint)}</p>` : ''}
    ${node.codeLinks?.length ? `<div class="channel-block"><h3>Code links</h3>${node.codeLinks.map(l => `<div class="channel-row"><code>${esc(l.path)} :: ${esc(l.symbol)}</code>${l.language || l.revision ? ` <small>${esc([l.language, l.revision ? `rev ${l.revision}` : ''].filter(Boolean).join(' · '))}</small>` : ''}</div>`).join('')}</div>` : ''}
    ${node.pluginData && Object.keys(node.pluginData).length ? `<div class="channel-block"><h3>Adapter data</h3>${Object.entries(node.pluginData).map(([key, value]) => `<div class="channel-row"><code>${esc(key)}=${esc(value)}</code></div>`).join('')}</div>` : ''}
    <div class="status ${missing ? 'warning' : ''}">${missing ? '◌ Evidence gap detected' : '✓ Supporting records available'}<small>${missing ? 'Missing records are not inferred or fabricated.' : 'Linked records are not independently verified.'}</small></div>
    <h3>${evidenceSelection ? 'Selected development record' : 'Supporting evidence'}</h3>
    ${records.map(n => `<article class="record ${n.status === 'missing' ? 'missing' : ''}"><button type="button" class="record-link" data-node="${esc(n.id)}"><i class="dot" style="background:${nodeColor(n)}"></i> ${esc(n.label)} <span>${esc(n.kind)} · ↗</span></button><div class="source">${esc(sourceLabel(n) ?? 'SOURCE NOT PROVIDED')}</div><p>${esc(n.content || n.description || 'Evidence content is missing from this snapshot.')}</p><code>${esc(n.id)}</code></article>`).join('') || '<div class="empty-inline">No development records reachable from this node.</div>'}
    <h3>${evidenceSelection ? 'Affected targets · reverse trace' : 'Decision path'}</h3>
    <div class="path">${links.map(nodeButton).join('') || '<p class="muted">No linked records in this snapshot.</p>'}</div>
    ${evidenceSelection && recordContext.length ? `<h3>Linked development records</h3><div class="path">${recordContext.map(nodeButton).join('')}</div>` : ''}
    ${!evidenceSelection ? `<h3>Logical dependencies</h3><div class="path">${dependencies.map(nodeButton).join('') || '<p class="muted">No linked dependencies in this snapshot.</p>'}</div>` : ''}
    ${candidateDeps.size ? `<h3>Candidate links · unconfirmed</h3><p class="muted">Only an inferred, unresolved, or stale link exists — not counted as dependencies.</p><div class="path">${version.nodes.filter(n => candidateDeps.has(n.id)).map(nodeButton).join('')}</div>` : ''}
    ${pinned(node.id) ? '<p class="local-pin-reference"><strong>Local pin.</strong> Kept in this page only. Not a graph link or development evidence.</p>' : ''}
  `;

  directLinksMount.innerHTML = `
    <h3>Incoming links (${incoming.length})</h3>
    <div class="path">${incoming.map(edge => linkButton(edge.from, `${edge.type}${edgeStateLabel(edge)}`)).join('') || '<p class="muted">No explicit incoming links.</p>'}</div>
    <h3>Outgoing links (${outgoing.length})</h3>
    <div class="path">${outgoing.map(edge => linkButton(edge.to, `${edge.type}${edgeStateLabel(edge)}`)).join('') || '<p class="muted">No explicit outgoing links.</p>'}</div>
  `;
  wire();
}

let impactNode: Node | undefined;
let impactRequest: AbortController | undefined;

function clearImpact() {
  impactRequest?.abort();
  impactNode = undefined;
  impactPanel.hidden = true;
  impactPanel.replaceChildren();
}

function renderImpactControl() {
  const node = version.nodes.find(n => n.id === selected);
  if (impactNode === node) return;
  clearImpact();
  if (!node || isRecord(node)) return;
  impactNode = node;
  impactPanel.hidden = false;
  impactPanel.innerHTML = `<button type="button" id="find-dependents">Find dependents</button>
    <span class="muted">of ${esc(nodeCaption(node))}</span>
    <p id="impact-status" class="muted" role="status"></p>
    <div id="impact-results"></div>`;
  const button = impactPanel.querySelector<HTMLButtonElement>('#find-dependents')!;
  const status = impactPanel.querySelector<HTMLElement>('#impact-status')!;
  const results = impactPanel.querySelector<HTMLElement>('#impact-results')!;
  const snapshot = version;
  button.onclick = async () => {
    impactRequest?.abort();
    const request = (impactRequest = new AbortController());
    const live = () => !request.signal.aborted && results.isConnected;
    results.replaceChildren();
    status.textContent = 'Finding dependents in this snapshot…';
    try {
      const impact = await loadImpact(snapshot.id, node.id, request.signal);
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

function nodeFor(index: number) {
  const ids = ['target:hero', 'target:cta', 'target:flow-review'];
  return version.nodes.find(n => n.id === ids[index]);
}

let generation = 0;
let projectQuery = '';
let projectRequest: AbortController | undefined;

function renderProjectMap() {
  viewer.innerHTML = `<div class="artboard-stage">
    <section class="project-map" aria-label="Project search">
      <form id="project-search">
        <label><span class="sr-only">Search project objects</span><input name="q" type="search" value="${esc(projectQuery)}" placeholder="Search label, ID, or source…"></label>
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
  logic.disabled = !selected;
  logic.onclick = inspectLogic;
  const snapshotId = version.id;
  const ids = new Set(version.nodes.map(node => node.id));
  async function search(query: string) {
    projectRequest?.abort();
    const request = (projectRequest = new AbortController());
    const live = () => !request.signal.aborted && results.isConnected;
    results.replaceChildren();
    status.textContent = 'Loading project index…';
    try {
      const data = await loadProjectIndex(snapshotId, query, request.signal);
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
      wire();
      if (selected) choose(selected, false);
    } catch (error) {
      if (live()) status.textContent = error instanceof Error ? error.message : 'Project index unavailable.';
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    projectQuery = input.value;
    void search(projectQuery);
  };
  void search(projectQuery);
}

const layers = ['Surface', 'Logic & architecture', 'Provenance & evidence'];
const currentGraph = () => pathGraph(version, selected, filter, pathResult);

// The stored result feeds one shared state; whichever view is mounted
// consumes it — a late response re-renders the open view instead of
// silently updating only the 3D scene.
const pathQuery = createPathQuery(
  (snapshot, from, to, signal) => loadPath(snapshot, from, to, signal),
  result => {
    if (result.snapshotId !== version.id || result.fromId !== selected) return;
    pathResult = result;
    if (mode === 'space') {
      renderPathPanel();
      renderRelationships();
      spaceHandle?.update(spaceOptions());
      if (result.status === 'found') spaceHandle?.flyTo(result.fromId);
    } else if (mode === 'logic') {
      renderLogicMap();
    } else if (mode === 'context') {
      renderRelationships();
      scene3D?.rebuild(currentGraph(), selected, 'none');
    }
  },
);

function renderRelationships() {
  const { nodes, edges, limited } = currentGraph();
  const byId = new Map(nodes.map(n => [n.id, n]));
  const scope = document.querySelector('#graph-scope');
  if (scope) scope.textContent = `${nodes.length} nodes · ${edges.length} edges${limited ? ' · partial' : ''}`;
  const relMount = document.querySelector('#graph-relationships');
  if (relMount) {
    relMount.innerHTML = `<h3>Visible relationships</h3>${edges.map(e => `<div class="graph-link"><button type="button" data-node="${esc(e.from)}">${esc(nodeCaption(byId.get(e.from)!))}</button><code style="color:${edgeColor(e)}">${esc(e.type)}${edgeStateLabel(e)} →</code><button type="button" data-node="${esc(e.to)}">${esc(nodeCaption(byId.get(e.to)!))}</button></div>`).join('') || '<p class="muted">No connections match this filter.</p>'}`;
  }
  wire();
}

function renderLogicMap() {
  const { nodes, edges, pathNodes, pathEdges } = currentGraph();
  const rows = layers.map((_, i) => nodes.filter(n => group(n) === i));
  const width = 840;
  const height = Math.max(340, 100 + Math.max(1, ...rows.map(row => row.length)) * 74);
  const positions = new Map<string, { x: number; y: number }>();
  rows.forEach((row, i) => row.forEach((n, j) => positions.set(n.id, { x: 145 + i * 275, y: 92 + 72 * j })));

  const pairCounts = new Map<string, number>();
  edges.forEach(e => {
    const key = e.from < e.to ? `${e.from}\u0000${e.to}` : `${e.to}\u0000${e.from}`;
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
  });
  const pairSlots = new Map<string, number>();
  const edgeSpecs = edges.map(e => {
    const a = positions.get(e.from)!;
    const b = positions.get(e.to)!;
    const color = edgeColor(e);
    const pairKey = e.from < e.to ? `${e.from}\u0000${e.to}` : `${e.to}\u0000${e.from}`;
    const slot = pairSlots.get(pairKey) ?? 0;
    pairSlots.set(pairKey, slot + 1);
    const pairCount = pairCounts.get(pairKey) ?? 1;
    // Cap total lane span so arrow endpoints stay within the card's ±25 half-height
    const laneStep = Math.min(12, 44 / Math.max(1, pairCount - 1));
    const delta = (slot - (pairCount - 1) / 2) * laneStep;
    const sameColumn = a.x === b.x;
    const ax = a.x + (sameColumn ? 92 : Math.sign(b.x - a.x) * 92);
    const bx = b.x + (sameColumn ? 92 : -Math.sign(b.x - a.x) * 92);
    const bend = sameColumn ? ax + 24 + Math.abs(delta) : (ax + bx) / 2 + delta;
    const self = e.from === e.to;
    const ay = a.y + delta + (self ? -8 : 0);
    const by = b.y + delta + (self ? 8 : 0);
    const labelY = self ? ay - 10 : (ay + by) / 2 - 5 + delta;
    const active = e.from === selected || e.to === selected;
    return { e, color, active, ax, ay, bx, by, bend, labelX: bend, labelY };
  });
  const byLabelX = [...edgeSpecs].sort((s, t) => s.labelX - t.labelX || s.labelY - t.labelY);
  for (let i = 0; i < byLabelX.length; i++) {
    const spec = byLabelX[i];
    for (let j = 0; j < i; j++) {
      const other = byLabelX[j];
      if (Math.abs(other.labelX - spec.labelX) < 60 && Math.abs(other.labelY - spec.labelY) < 14) {
        spec.labelY = Math.max(spec.labelY, other.labelY + 14);
      }
    }
  }
  const connections = edgeSpecs.map(s => `<g class="map-edge ${s.active ? 'is-active' : ''}"><title>${esc(s.e.from)} ${esc(s.e.type)} ${esc(s.e.to)}</title><path d="M${s.ax} ${s.ay} C${s.bend} ${s.ay},${s.bend} ${s.by},${s.bx} ${s.by}" fill="none" stroke="${pathEdges.some(e=>sameEdge(e,s.e)) ? '#ff5900' : s.color}" stroke-opacity="${s.active ? '0.92' : isUnconfirmedEdge(s.e) ? '0.26' : '0.45'}" stroke-width="${pathEdges.some(e=>sameEdge(e,s.e)) ? '4' : s.active ? '1.8' : '1.25'}" ${edgeGroup(s.e) === 'evidence' || isUnconfirmedEdge(s.e) ? 'stroke-dasharray="4 3"' : ''} marker-end="url(#graph-arrow)"/><text class="map-edge-label" x="${s.labelX}" y="${s.labelY}" text-anchor="middle" fill="${s.color}">${esc(s.e.type)}${edgeStateLabel(s.e)}</text></g>`).join('');

  const trunc = (s: string, len: number) => (s.length > len ? s.slice(0, len - 1) + '…' : s);
  const cards = nodes.map(n => {
    const { x, y } = positions.get(n.id)!;
    const caption = nodeCaption(n);
    return `<g class="map-node ${pathNodes.has(n.id) ? 'path-highlight' : ''}" role="button" tabindex="0" data-node="${esc(n.id)}" aria-label="${esc(n.kind)}: ${esc(caption)}" transform="translate(${x - 92} ${y - 25})"><title>${esc(caption)} · ${esc(n.id)}</title><rect width="184" height="50" rx="10" stroke="${nodeColor(n)}"/><text x="12" y="18" fill="${nodeColor(n)}" class="map-kind">${esc(n.kind)}</text><text x="12" y="36" class="map-title">${esc(trunc(caption, 24))}</text></g>`;
  }).join('');

  const mount = document.querySelector('#logic-map')!;
  mount.innerHTML = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="Classified relationship map" role="group"><defs><marker id="graph-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#94aabd"/></marker></defs>${layers.map((label, i) => `<rect class="map-column" x="${i * 275 + 18}" y="14" width="254" height="${height - 28}" rx="14"/><text class="map-layer" text-anchor="middle" x="${i * 275 + 145}" y="42">${label}</text>`).join('')}${connections}${cards}</svg>`;
  mount.querySelectorAll<SVGGElement>('[data-node]').forEach(el => {
    el.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        choose(el.dataset.node!, true);
      }
    };
  });
  renderRelationships();
}

async function renderView() {
  if (!bundle) return;
  projectRequest?.abort();
  clearImpact();
  generation++;
  const gen = generation;
  scene3D?.dispose();
  scene3D = undefined;
  disposeSpace();
  viewer.className = `canvas-stage mode-${mode}`;
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', (b as HTMLElement).dataset.mode === mode));

  const targets = version.nodes.filter(n => n.kind === 'target');
  document.querySelector('#targets')!.innerHTML = version.nodes.map(nodeButton).join('');
  document.querySelector('#graph-relationships')!.innerHTML = '';

  const initial = version.nodes.some(n => n.id === selected) ? selected : targets[0]?.id || version.nodes[0]?.id || '';
  selected = initial;

  const isDemo = previewMode === 'assembly-demo' && version.capture == null;
  document.querySelector('#mode-badge')!.textContent = isDemo ? 'DEMO' : 'READ-ONLY';
  document.querySelector('#mode-dot')!.classList.toggle('is-demo', isDemo);

  if (mode === 'context') activeCamPreset = 'hero';
  renderFinding();
  renderBottomDock();

  if (mode === 'html') {
    if (version.capture != null) {
      renderCapture();
    } else {
      viewer.innerHTML = `<div class="artboard-stage">${artifactCardMarkup()}</div>`;
      if (canRunAssembly()) wireAssembly();
    }
    renderBottomDock();
  }

  if (mode === 'project') renderProjectMap();

  if (mode === 'flow') {
    viewer.innerHTML = '<div class="artboard-stage"><div id="diagram" class="diagram"></div></div>';
    const diagram = document.querySelector<HTMLDivElement>('#diagram')!;
    try {
      const { default: mermaid } = await import('mermaid');
      if (gen !== generation) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'dark',
        themeVariables: {
          primaryColor: '#162433',
          primaryTextColor: '#e5edf3',
          primaryBorderColor: '#67ddc8',
          lineColor: '#697e91',
          fontFamily: 'Inter, system-ui, sans-serif',
        },
      });
      const safeLabel = (s: string) => s.replace(/["<>\[\]{}]/g, '');
      const schematic = canRunAssembly() ? '\nconfirm["Confirm placement · Demo step"]\nn0 --> n1 --> n2 --> confirm' : '';
      const chart = 'flowchart TD\n' + targets.map((n, i) => `n${i}["${safeLabel(nodeCaption(n))}"]`).join('\n') + schematic;
      const result = await mermaid.render(`flow${gen}`, chart);
      if (gen !== generation) return;
      diagram.innerHTML = result.svg;
      diagram.querySelectorAll<SVGGElement>('g.node').forEach(el => {
        const m = el.id.match(/flowchart-n(\d+)-/);
        if (m && targets[+m[1]]) {
          el.dataset.node = targets[+m[1]].id;
          el.setAttribute('tabindex', '0');
          el.setAttribute('role', 'button');
          el.setAttribute('aria-label', nodeCaption(targets[+m[1]]));
          el.onkeydown = e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              choose(el.dataset.node!, true);
            }
          };
        }
      });
    } catch {
      diagram.innerHTML = '<p class="muted">Mermaid renderer unavailable. The stable-ID flow remains usable below.</p>' + targets.map(n => `<button type="button" data-node="${esc(n.id)}">${esc(nodeCaption(n))}<small>${esc(n.id)}</small></button><span>↓</span>`).join('');
    }
  }

  if (mode === 'logic') {
    viewer.innerHTML = '<div class="artboard-stage"><div id="logic-map"></div></div>';
    renderLogicMap();
  }

  if (mode === 'space') {
    await renderSpaceView(gen);
  }

  if (mode === 'context') {
    viewer.innerHTML = '<div id="scene" class="scene-full"></div>';
    renderRelationships();
    wire();
    if (initial) choose(initial, false);
    try {
      const { mountScene3D } = await import('./scene3d');
      if (gen !== generation) return;
      const mount = document.querySelector<HTMLDivElement>('#scene')!;
      scene3D = mountScene3D(mount, id => choose(id, true));
      scene3D.rebuild(currentGraph(), selected, 'none');
    } catch {
      if (gen === generation) {
        document.querySelector('#scene')!.innerHTML = '<div class="artboard-stage"><div class="artboard-card empty-card">3D rendering is unavailable in this browser. Open Nodes to inspect relationships.</div></div>';
      }
    }
  }

  if (gen !== generation) return;
  wire();
  if (selected) choose(selected, false);
  else {
    renderFinding();
    detail.innerHTML = '<p class="muted">No nodes in this snapshot.</p>';
    document.querySelector('#count')!.textContent = '00';
  }
}

document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b => {
  b.onclick = () => {
    mode = b.dataset.mode!;
    void renderView();
  };
});

function spaceDiff() {
  const other = spaceCompare ? bundle.versions.find(v => v.id === spaceCompare && v.id !== version.id) : undefined;
  if (!other) return null;
  const d = diffVersions(other, version);
  const visible = new Set(currentGraph().nodes.map(n => n.id));
  const edgeVisible = (e: Edge) => filter === 'all' || edgeGroup(e) === filter;
  const addedEdges = d.addedEdges.filter(edgeVisible);
  const removedEdges = d.removedEdges.filter(edgeVisible);
  // A link whose confirmation state changed is one identity change, not
  // an added+removed pair.
  const stateChangedEdges = d.stateChangedEdges.filter(pair => edgeVisible(pair.after));
  const contextIds = new Set([...removedEdges, ...addedEdges, ...stateChangedEdges.map(p => p.after)].flatMap(e => [e.from, e.to]));
  const ghostIds = new Set(d.removed.filter(id => !visible.has(id)));
  const context = new Set([...contextIds].filter(id => !visible.has(id) && !ghostIds.has(id)));
  return { other, d, addedEdges, removedEdges, stateChangedEdges, diff: { added: new Set(d.added), removed: new Set(d.removed), changed: new Set(d.changed), addedEdges, removedEdges, changedEdges: stateChangedEdges.map(p => p.after), ghosts: other.nodes.filter(n => ghostIds.has(n.id)), context: version.nodes.filter(n => context.has(n.id)) } as SpaceDiff };
}

function artifactCardMarkup() {
  const targets = version.nodes.filter(n => n.kind === 'target');
  if (canRunAssembly()) {
    const hero = nodeFor(0);
    const cta = nodeFor(1);
    const flow = nodeFor(2);
    return `<div class="artboard-card mock">
      <div class="mock-nav"><strong>◈ ASSEMBLY LAB</strong><span>Product &nbsp; Journal &nbsp; Company</span></div>
      <button type="button" class="hero-anchor canvas-pin-target" data-node="${esc(hero?.id || '')}"><span class="anchor-label">${esc(hero?.id || 'unmapped')}</span><span class="pill">LIVE DEMO / SYNTHETIC FIXTURE</span><h2>${esc(hero?.label || 'Assembly workbench')}<span>.</span></h2><p>Fit a new part to the core without moving any installed cell.</p></button>
      <section class="assembly-workbench" aria-label="Runnable assembly">
        <ul id="assembly-board" class="assembly-board" aria-label="Installed grid cells"></ul>
        <div class="assembly-actions">
          <button type="button" class="mock-cta canvas-pin-target" id="run-assembly" data-canvas-action data-node="${esc(cta?.id || '')}">${esc(cta?.label || 'Auto-assemble')}</button>
          <button type="button" class="assembly-control" id="reset-assembly">Reset</button>
          <button type="button" class="assembly-control" id="inspect-logic" data-canvas-action data-node="${esc(cta?.id || '')}">Inspect Logic ↗</button>
        </div>
        <section id="runtime-observations" class="runtime-observations" aria-label="Runtime observations" aria-live="polite"></section>
      </section>
      <button type="button" class="mock-card canvas-pin-target" data-node="${esc(flow?.id || '')}"><span>01 — RESEARCH TO RELEASE</span><strong>${esc(flow?.label || 'Review before you publish')}</strong><span>${version.id === 'v1' ? 'Confirm placement → Check the join' : 'Validate edge contact → Confirm placement'}</span></button>
      <div class="mock-bottom">STABLE ANCHORS. VISIBLE DECISIONS.<span>${esc(version.label)}</span></div>
    </div>`;
  }
  return `<div class="artboard-card mock generic-preview"><span class="pill">NON-EXECUTING ARTIFACT PREVIEW</span><h2>${esc(version.label)}</h2><p>Select a recorded target to inspect it. This view does not execute imported project code.</p>
    ${targets.map(target => `<button type="button" class="mock-card canvas-pin-target" data-node="${esc(target.id)}"><strong>${esc(target.label)}</strong><span>${esc(target.description || target.id)}</span></button>`).join('')}</div>`;
}

function spaceOptions(): SpaceOptions {
  const { nodes, edges, pathNodes, pathEdges } = currentGraph();
  return { nodes, edges, pathNodes, pathEdges, selected, diff: spaceDiff()?.diff ?? null, onSelect: id => activateCanvas(id) };
}

function renderPathPanel() {
  const panel=viewer.querySelector<HTMLElement>('#path-panel');
  if(!panel)return;
  const result=pathResult;
  panel.innerHTML=`<form id="path-form"><label>One-hop calls from <code>${esc(selected)}</code> to <select id="path-to" aria-label="Path destination">${version.nodes.filter(n=>n.id!==selected).map(n=>`<option value="${esc(n.id)}" ${n.id===result?.toId?'selected':''}>${esc(nodeCaption(n))} · ${esc(n.id)}</option>`).join('')}</select></label><button>Find path</button></form><div id="path-status" role="status">${result ? result.status==='found' ? `<strong>Declared calls path</strong><p><code>${esc(result.fromId)}</code> → calls → <code>${esc(result.toId)}</code></p>${result.nodes.map(n=>(n.source!=null?`<p>${esc(n.id)} source: ${esc(typeof n.source==='string'?n.source:JSON.stringify(n.source))}</p>`:'')+(n.codeLinks??[]).map(l=>`<p>${esc(n.id)} code link: ${esc(l.path)} :: ${esc(l.symbol)}${l.language||l.revision?` (${esc([l.language,l.revision?`rev ${l.revision}`:''].filter(Boolean).join(', '))})`:''}</p>`).join('')).join('')}<p>${result.gaps.map(g=>esc((g.nodeId ? g.nodeId+': ' : '')+g.kind)).join(' · ')}</p><p>Declared links do not verify source authenticity or causality.</p>` : result.status==='inferred_only' ? 'Only unconfirmed calls edges exist; none is confirmed.' : 'No declared one-hop calls path.' : 'Select a destination to query the local bundle.'}</div>`;
  panel.querySelector<HTMLFormElement>('#path-form')!.onsubmit=event=>{
    event.preventDefault();
    const destination=panel.querySelector<HTMLSelectElement>('#path-to')!.value;
    pathResult=null; spaceHandle?.update(spaceOptions());
    panel.querySelector<HTMLElement>('#path-status')!.textContent='Querying path…';
    void pathQuery.submit(version.id,selected,destination).catch(error=>{
      // A newer submission aborts the previous request — not a failure.
      if((error as {name?:string})?.name==='AbortError')return;
      if(panel.isConnected)panel.querySelector<HTMLElement>('#path-status')!.textContent=error instanceof Error?error.message:'Path lookup failed.';
    });
  };
}

function updateTourButton() {
  const btn = viewer.querySelector<HTMLButtonElement>('#space-tour');
  if (!btn) return;
  const s = spaceDiff();
  const count = s ? s.d.added.length + s.d.removed.length + s.d.changed.length + s.addedEdges.length + s.removedEdges.length + s.stateChangedEdges.length : 0;
  btn.hidden = !count;
  btn.textContent = `Walk through ${count} change${count === 1 ? '' : 's'}`;
  syncProtoTop();
}

function syncProtoTop() {
  const hud = viewer.querySelector<HTMLElement>('.space-hud'), proto = viewer.querySelector<HTMLElement>('.space-proto');
  if (hud && proto) {
    const top = hud.offsetTop + hud.offsetHeight + 10;
    proto.style.top = `${top}px`;
    proto.style.maxHeight = `calc(100% - ${top + 70}px)`;
  }
}

function renderTourStep(dir: number) {
  tourIndex = Math.min(tourSteps.length - 1, Math.max(0, tourIndex + dir));
  const step = tourSteps[tourIndex];
  if (!step) return;
  const bar = viewer.querySelector<HTMLElement>('#space-tour-bar')!;
  bar.hidden = false;
  bar.innerHTML = `<span>${tourIndex + 1}/${tourSteps.length} · <b>${esc(step.title)}</b> — ${esc(step.detail)}</span>
    <button type="button" data-tour="prev" ${tourIndex === 0 ? 'disabled' : ''}>← Prev</button>
    <button type="button" data-tour="next" ${tourIndex === tourSteps.length - 1 ? 'disabled' : ''}>Next →</button>
    <button type="button" data-tour="close">End</button>`;
  bar.querySelectorAll<HTMLButtonElement>('[data-tour]').forEach(b => b.onclick = () => {
    if (b.dataset.tour === 'close') { bar.hidden = true; tourIndex = -1; tourSteps = []; return; }
    renderTourStep(b.dataset.tour === 'next' ? 1 : -1);
  });
  if (version.nodes.some(n => n.id === step.id)) choose(step.id);
  spaceHandle?.flyTo(step.id);
}

function startTour() {
  const s = spaceDiff();
  if (!s) return;
  const { other, d } = s;
  const cap = (id: string) => nodeCaption(version.nodes.find(n => n.id === id) ?? other.nodes.find(n => n.id === id) ?? { label: id });
  const link = (e: Edge) => `${cap(e.from)} → ${cap(e.to)} · ${e.type}${edgeStateLabel(e)}`;
  tourSteps = [
    ...d.added.map(id => ({ id, title: 'Added', detail: `${cap(id)} is new in ${version.label}.` })),
    ...d.changed.map(id => ({ id, title: 'Changed', detail: `${cap(id)} differs from ${other.label}.` })),
    ...d.removed.map(id => ({ id, title: 'Removed', detail: `${cap(id)} existed in ${other.label} only.` })),
    ...s.addedEdges.map(e => ({ id: e.from, title: 'New link', detail: `${link(e)} is new in ${version.label}.` })),
    ...s.removedEdges.map(e => ({ id: e.from, title: 'Removed link', detail: `${link(e)} existed in ${other.label} only.` })),
    ...s.stateChangedEdges.map(pair => ({ id: pair.after.from, title: 'Link state changed', detail: `${link(pair.after)} — was “${edgeState(pair.before)}” in ${other.label}.` })),
  ];
  tourIndex = -1;
  renderTourStep(1);
}

async function renderSpaceView(gen: number) {
  tourIndex = -1; tourSteps = []; protoObserver?.disconnect(); protoObserver = undefined;
  const others = bundle.versions.filter(v => v.id !== version.id);
  if (!others.some(v => v.id === spaceCompare)) spaceCompare = '';
  const targets = version.nodes.filter(n => n.kind === 'target');
  viewer.innerHTML = `<div class="space-shell">
    <div id="space-scene"></div>
    <div class="space-hud">
      <label>Relationships <select id="graph-filter"><option value="all">All</option><option value="logic">Logic</option><option value="evidence">Development Evidence</option></select></label>
      <span id="graph-scope"></span>
      ${others.length ? `<label>Compare with <select id="space-compare"><option value="">Off</option>${others.map(v => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('')}</select></label>` : ''}
      <button type="button" id="space-tour" hidden></button>
    </div>
    <section class="space-proto" aria-label="Mapped product prototype">
      <header class="canvas-frame-head"><span>PRODUCT PROTOTYPE</span><b>${esc(version.label)}</b><button type="button" id="space-proto-toggle" aria-label="Collapse prototype">–</button></header>
      <div class="space-proto-body"></div>
    </section>
    <div id="space-tour-bar" role="status" hidden></div>
    <section id="path-panel" class="path-panel" aria-label="Path query"></section>
  </div>`;
  const filterSelect = viewer.querySelector<HTMLSelectElement>('#graph-filter')!;
  renderPathPanel();
  filterSelect.value = filter;
  const resetTour = () => { tourIndex = -1; tourSteps = []; viewer.querySelector<HTMLElement>('#space-tour-bar')!.hidden = true; };
  filterSelect.onchange = () => {
    filter = filterSelect.value as GraphFilter;
    resetTour();
    spaceHandle?.update(spaceOptions());
    updateTourButton();
    renderRelationships();
    choose(selected);
  };
  const compare = viewer.querySelector<HTMLSelectElement>('#space-compare');
  if (compare) {
    compare.value = spaceCompare;
    compare.onchange = () => { spaceCompare = compare.value; resetTour(); spaceHandle?.update(spaceOptions()); updateTourButton(); renderRelationships(); };
  }
  const body = viewer.querySelector<HTMLElement>('.space-proto-body')!;
  if (version.capture != null) renderCapture(body);
  else {
    body.innerHTML = artifactCardMarkup();
    if (canRunAssembly()) wireAssembly();
  }
  renderBottomDock();
  viewer.querySelector<HTMLButtonElement>('#space-proto-toggle')!.onclick = () => {
    const proto = viewer.querySelector<HTMLElement>('.space-proto')!;
    const collapsed = proto.classList.toggle('collapsed');
    viewer.querySelector<HTMLButtonElement>('#space-proto-toggle')!.textContent = collapsed ? '+' : '–';
  };
  viewer.querySelector<HTMLButtonElement>('#space-tour')!.onclick = startTour;
  updateTourButton();
  renderRelationships();
  wire();
  const mount = viewer.querySelector<HTMLElement>('#space-scene')!;
  try {
    const hud = viewer.querySelector<HTMLElement>('.space-hud');
    if (hud) { protoObserver = new ResizeObserver(syncProtoTop); protoObserver.observe(hud); }
    const handle = await createSpace(mount, spaceOptions());
    if (gen !== generation) { handle.dispose(); return; }
    spaceHandle = handle;
    if (selected) spaceHandle.flyTo(selected);
  } catch {
    if (gen === generation) mount.innerHTML = '<div class="empty">3D rendering is unavailable in this browser. The relationship list and prototype overlay remain usable.</div>';
  }
}

const disposeSpace = () => { spaceHandle?.dispose(); spaceHandle = undefined; protoObserver?.disconnect(); protoObserver = undefined; };

document.querySelector<HTMLSelectElement>('#version')!.onchange = e => {
  if (!bundle) return;
  pathResult = null; pathQuery.invalidate();
  version = bundle.versions.find(v => v.id === (e.target as HTMLSelectElement).value)!;
  if (!version.nodes.some(n => n.id === selected)) selected = version.nodes.find(n => n.kind === 'target')?.id || '';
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
    bundleSha256 = headerDigest && /^[0-9a-f]{64}$/.test(headerDigest)
      ? headerDigest
      : await bundleSha256Hex(new TextEncoder().encode(text)).catch(() => undefined);
    if (loaded?.schemaVersion !== 1 || !Array.isArray(loaded.versions) || !loaded.versions.length) {
      throw new Error('Expected schemaVersion 1 with nonempty versions');
    }
    bundle = loaded;
    previewMode = response.headers.get('X-Preview-Mode');
    version = bundle.versions.find(v => v.id === 'v2') ?? bundle.versions[0];
    const select = document.querySelector<HTMLSelectElement>('#version')!;
    select.innerHTML = bundle.versions.map(v => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('');
    select.value = version.id;
    await renderView();
  } catch (e) {
    viewer.innerHTML = `<div class="artboard-stage"><div class="artboard-card empty-card"><h2>Bundle could not be loaded</h2><p>${esc(String(e))}</p><p>Check the local bundle server and reload. No synthetic evidence has been substituted.</p></div></div>`;
    detail.textContent = 'No data loaded.';
  }
}

void init();
