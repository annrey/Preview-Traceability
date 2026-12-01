import { assemble } from '../assembly';
import { type Edge, type GraphFilter, diffVersions, edgeGroup, edgeState, edgeStateLabel, nodeCaption } from '../graph';
import { decideCompareBase } from '../compare';
import { esc } from '../inspector';
import { type SpaceDiff, type SpaceOptions, createSpace } from '../space';
import { state } from '../state';
import { activateCanvas, wireAssembly } from './assembly';
import { renderCapture } from './capture-panel';
import { choose, renderDetail, wire } from './detail';
import { renderBottomDock } from './dock';
import { renderRelationships } from './graph-view';
import { renderPathPanel } from './paths';
import { hideRecordedAnchor, showRecordedAnchor } from '../anchor-tip';
import { canRunAssembly, currentGraph, detail, nodeFor, ui, viewer } from '../shell';

export function spaceDiff() {
  const other = state.compareBase ? state.bundle.versions.find(v => v.id === state.compareBase && v.id !== state.version.id) : undefined;
  if (!other) return null;
  const d = diffVersions(other, state.version);
  const visible = new Set(currentGraph().nodes.map(n => n.id));
  const edgeVisible = (e: Edge) => state.filter === 'all' || edgeGroup(e) === state.filter;
  const addedEdges = d.addedEdges.filter(edgeVisible);
  const removedEdges = d.removedEdges.filter(edgeVisible);
  // A link whose confirmation state changed is one identity change, not
  // an added+removed pair.
  const stateChangedEdges = d.stateChangedEdges.filter(pair => edgeVisible(pair.after));
  const contextIds = new Set([...removedEdges, ...addedEdges, ...stateChangedEdges.map(p => p.after)].flatMap(e => [e.from, e.to]));
  const ghostIds = new Set(d.removed.filter(id => !visible.has(id)));
  const context = new Set([...contextIds].filter(id => !visible.has(id) && !ghostIds.has(id)));
  return { other, d, addedEdges, removedEdges, stateChangedEdges, diff: { added: new Set(d.added), removed: new Set(d.removed), changed: new Set(d.changed), addedEdges, removedEdges, changedEdges: stateChangedEdges.map(p => p.after), ghosts: other.nodes.filter(n => ghostIds.has(n.id)), context: state.version.nodes.filter(n => context.has(n.id)) } as SpaceDiff };
}

export function artifactCardMarkup() {
  const targets = state.version.nodes.filter(n => n.kind === 'target');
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
      <button type="button" class="mock-card canvas-pin-target" data-node="${esc(flow?.id || '')}"><span>01 — RESEARCH TO RELEASE</span><strong>${esc(flow?.label || 'Review before you publish')}</strong><span>${state.version.id === 'v1' ? 'Confirm placement → Check the join' : 'Validate edge contact → Confirm placement'}</span></button>
      <div class="mock-bottom">STABLE ANCHORS. VISIBLE DECISIONS.<span>${esc(state.version.label)}</span></div>
    </div>`;
  }
  return `<div class="artboard-card mock generic-preview"><span class="pill">NON-EXECUTING ARTIFACT PREVIEW</span><h2>${esc(state.version.label)}</h2><p>Select a recorded target to inspect it. This view does not execute imported project code.</p>
    ${targets.map(target => `<button type="button" class="mock-card canvas-pin-target" data-node="${esc(target.id)}"><strong>${esc(target.label)}</strong><span>${esc(target.description || target.id)}</span></button>`).join('')}</div>`;
}

export function spaceOptions(): SpaceOptions {
  const { nodes, edges, pathNodes, pathEdges } = currentGraph();
  return {
    nodes,
    edges,
    pathNodes,
    pathEdges,
    selected: state.selected,
    diff: spaceDiff()?.diff ?? null,
    onSelect: id => activateCanvas(id),
    onHover: (id, x, y) => showRecordedAnchor(id, x, y),
    onHoverEnd: () => hideRecordedAnchor(),
  };
}

export function syncSpaceCompareChrome() {
  const select = viewer.querySelector<HTMLSelectElement>('#space-compare');
  if (select) select.value = state.compareBase;
  if (!state.compareBase) {
    ui.tourIndex = -1;
    ui.tourSteps = [];
    const bar = viewer.querySelector<HTMLElement>('#space-tour-bar');
    if (bar) bar.hidden = true;
  }
  updateTourButton();
}

export function refreshSpaceCompare() {
  ui.tourIndex = -1;
  ui.tourSteps = [];
  const bar = viewer.querySelector<HTMLElement>('#space-tour-bar');
  if (bar) bar.hidden = true;
  ui.spaceHandle?.update(spaceOptions());
  syncSpaceCompareChrome();
}

export function updateTourButton() {
  const btn = viewer.querySelector<HTMLButtonElement>('#space-tour');
  if (!btn) return;
  const s = spaceDiff();
  const count = s ? s.d.added.length + s.d.removed.length + s.d.changed.length + s.addedEdges.length + s.removedEdges.length + s.stateChangedEdges.length : 0;
  btn.hidden = !count;
  btn.textContent = `Walk through ${count} change${count === 1 ? '' : 's'}`;
  syncProtoTop();
}

export function syncProtoTop() {
  const hud = viewer.querySelector<HTMLElement>('.space-hud'), proto = viewer.querySelector<HTMLElement>('.space-proto');
  if (hud && proto) {
    const top = hud.offsetTop + hud.offsetHeight + 10;
    proto.style.top = `${top}px`;
    proto.style.maxHeight = proto.classList.contains('collapsed') ? 'none' : `calc(100% - ${top + 70}px)`;
  }
}

// The HUD observer misses position-only moves (a height resize can
// shift the toolbar without resizing it), so sync on viewport resize.
addEventListener('resize', syncProtoTop);

export function renderTourStep(dir: number) {
  ui.tourIndex = Math.min(ui.tourSteps.length - 1, Math.max(0, ui.tourIndex + dir));
  const step = ui.tourSteps[ui.tourIndex];
  if (!step) return;
  const bar = viewer.querySelector<HTMLElement>('#space-tour-bar')!;
  bar.hidden = false;
  bar.innerHTML = `<span>${ui.tourIndex + 1}/${ui.tourSteps.length} · <b>${esc(step.title)}</b> — ${esc(step.detail)}</span>
    <button type="button" data-tour="prev" ${ui.tourIndex === 0 ? 'disabled' : ''}>← Prev</button>
    <button type="button" data-tour="next" ${ui.tourIndex === ui.tourSteps.length - 1 ? 'disabled' : ''}>Next →</button>
    <button type="button" data-tour="close">End</button>`;
  bar.querySelectorAll<HTMLButtonElement>('[data-tour]').forEach(b => b.onclick = () => {
    if (b.dataset.tour === 'close') { bar.hidden = true; ui.tourIndex = -1; ui.tourSteps = []; return; }
    renderTourStep(b.dataset.tour === 'next' ? 1 : -1);
  });
  if (state.version.nodes.some(n => n.id === step.id)) choose(step.id);
  ui.spaceHandle?.flyTo(step.id);
}

export function startTour() {
  const s = spaceDiff();
  if (!s) return;
  const { other, d } = s;
  const cap = (id: string) => nodeCaption(state.version.nodes.find(n => n.id === id) ?? other.nodes.find(n => n.id === id) ?? { label: id });
  const link = (e: Edge) => `${cap(e.from)} → ${cap(e.to)} · ${e.type}${edgeStateLabel(e)}`;
  ui.tourSteps = [
    ...d.added.map(id => ({ id, title: 'Added', detail: `${cap(id)} is new in ${state.version.label}.` })),
    ...d.changed.map(id => ({ id, title: 'Changed', detail: `${cap(id)} differs from ${other.label}.` })),
    ...d.removed.map(id => ({ id, title: 'Removed', detail: `${cap(id)} existed in ${other.label} only.` })),
    ...s.addedEdges.map(e => ({ id: e.from, title: 'New link', detail: `${link(e)} is new in ${state.version.label}.` })),
    ...s.removedEdges.map(e => ({ id: e.from, title: 'Removed link', detail: `${link(e)} existed in ${other.label} only.` })),
    ...s.stateChangedEdges.map(pair => ({ id: pair.after.from, title: 'Link state changed', detail: `${link(pair.after)} — was “${edgeState(pair.before)}” in ${other.label}.` })),
  ];
  ui.tourIndex = -1;
  renderTourStep(1);
}

export async function renderSpaceView(gen: number) {
  ui.tourIndex = -1; ui.tourSteps = []; ui.protoObserver?.disconnect(); ui.protoObserver = undefined;
  const others = state.bundle.versions.filter(v => v.id !== state.version.id);
  const decision = decideCompareBase({
    compareBase: state.compareBase,
    boundObjectId: state.compareBaseObjectId,
    selectedObjectId: state.selected,
    otherSnapshotIds: others.map(v => v.id),
  });
  state.compareBase = decision.compareBase;
  state.compareBaseObjectId = decision.boundObjectId;
  const targets = state.version.nodes.filter(n => n.kind === 'target');
  viewer.innerHTML = `<div class="space-shell">
    <div id="space-scene"></div>
    <div class="space-hud">
      <label>Relationships <select id="graph-filter"><option value="all">All</option><option value="logic">Logic</option><option value="evidence">Development Evidence</option></select></label>
      <span id="graph-scope"></span>
      <span id="graph-legend" class="dock-legend"></span>
      ${others.length ? `<label>Compare with <select id="space-compare"><option value="">Off</option>${others.map(v => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('')}</select></label>` : ''}
      <button type="button" id="space-tour" hidden></button>
    </div>
    <section class="space-proto" aria-label="Mapped product prototype">
      <header class="canvas-frame-head"><span>PRODUCT PROTOTYPE</span><b>${esc(state.version.label)}</b><button type="button" id="space-proto-toggle" aria-expanded="true" aria-label="Collapse prototype">–</button></header>
      <div class="space-proto-body"></div>
    </section>
    <div id="space-tour-bar" role="status" hidden></div>
    <section id="path-panel" class="path-panel" aria-label="Path query"></section>
  </div>`;
  const filterSelect = viewer.querySelector<HTMLSelectElement>('#graph-filter')!;
  renderPathPanel();
  filterSelect.value = state.filter;
  const resetTour = () => { ui.tourIndex = -1; ui.tourSteps = []; viewer.querySelector<HTMLElement>('#space-tour-bar')!.hidden = true; };
  filterSelect.onchange = () => {
    state.filter = filterSelect.value as GraphFilter;
    resetTour();
    ui.spaceHandle?.update(spaceOptions());
    updateTourButton();
    renderRelationships();
    choose(state.selected);
  };
  const compare = viewer.querySelector<HTMLSelectElement>('#space-compare');
  if (compare) {
    compare.value = state.compareBase;
    compare.onchange = () => {
      state.compareBase = compare.value;
      state.compareBaseObjectId = state.selected;
      refreshSpaceCompare();
      renderRelationships();
      renderDetail();
    };
  }
  const body = viewer.querySelector<HTMLElement>('.space-proto-body')!;
  if (state.version.capture != null) renderCapture(body);
  else {
    body.innerHTML = artifactCardMarkup();
    if (canRunAssembly()) wireAssembly();
  }
  renderBottomDock();
  const protoSection = viewer.querySelector<HTMLElement>('.space-proto')!;
  const actions = body.querySelector<HTMLElement>('.assembly-actions');
  if (actions) {
    const footer = document.createElement('div');
    footer.className = 'space-proto-actions';
    footer.append(actions);
    protoSection.append(footer);
  }
  protoSection.classList.toggle('collapsed', ui.protoCollapsed ?? true);
  const protoToggle = viewer.querySelector<HTMLButtonElement>('#space-proto-toggle')!;
  const syncProtoToggle = () => {
    const collapsed = protoSection.classList.contains('collapsed');
    protoToggle.textContent = collapsed ? '+' : '–';
    protoToggle.setAttribute('aria-expanded', String(!collapsed));
    protoToggle.setAttribute('aria-label', collapsed ? 'Expand prototype' : 'Collapse prototype');
  };
  syncProtoToggle();
  protoToggle.onclick = () => {
    ui.protoCollapsed = protoSection.classList.toggle('collapsed');
    syncProtoToggle();
    syncProtoTop();
  };
  viewer.querySelector<HTMLButtonElement>('#space-tour')!.onclick = startTour;
  updateTourButton();
  renderRelationships();
  wire();
  const mount = viewer.querySelector<HTMLElement>('#space-scene')!;
  try {
    const hud = viewer.querySelector<HTMLElement>('.space-hud');
    if (hud) { ui.protoObserver = new ResizeObserver(syncProtoTop); ui.protoObserver.observe(hud); }
    const handle = await createSpace(mount, spaceOptions());
    if (gen !== ui.generation) { handle.dispose(); return; }
    ui.spaceHandle = handle;
    if (state.spacePose) {
      handle.lookAt(state.spacePose);
      state.spacePose = null;
    } else if (state.selected) {
      ui.spaceHandle.flyTo(state.selected);
    }
  } catch {
    if (gen === ui.generation) mount.innerHTML = '<div class="empty">3D rendering is unavailable in this browser. The relationship list and prototype overlay remain usable.</div>';
  }
}

export const disposeSpace = () => { ui.spaceHandle?.dispose(); ui.spaceHandle = undefined; ui.protoObserver?.disconnect(); ui.protoObserver = undefined; };
