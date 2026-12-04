import { assemblySessions } from './assembly-sessions';
import { type Cell, isAssemblySnapshot } from './assembly';
import { type Node, anchorHint, nodeCaption, nodeColor } from './graph';
import { esc } from './inspector';
import { pathGraph } from './path-query';
import { type Scene3DController } from './scene3d';
import { type SpaceHandle } from './space';
import { type InspectorTab, state } from './state';

export const ui = {
  spaceHandle: undefined as SpaceHandle | undefined,
  tourIndex: -1,
  tourSteps: [] as { id: string; title: string; detail: string }[],
  protoObserver: undefined as ResizeObserver | undefined,
  protoCollapsed: undefined as boolean | undefined,
  pathPanelCollapsed: undefined as boolean | undefined,
  scene3D: undefined as Scene3DController | undefined,
  runNumber: 0,
  renderedFindingKey: '',
  generation: 0,
  projectQuery: '',
  projectRequest: undefined as AbortController | undefined,
  impactNode: undefined as Node | undefined,
  impactRequest: undefined as AbortController | undefined,
};

// undefined = follow the viewport-height default; keeps the user's choice across overlay rebuilds

export const canvasPins = new Map<string, Set<string>>();
export const canvasNotes = new Map<string, Map<string, string>>();
export const pinned = (id: string) => canvasPins.get(state.version.id)?.has(id) ?? false;

export function notesFor(snapshotId: string): Map<string, string> {
  let notes = canvasNotes.get(snapshotId);
  if (!notes) {
    notes = new Map();
    canvasNotes.set(snapshotId, notes);
  }
  return notes;
}

export function collectedNotes(snapshotId: string): { objectId: string; text: string }[] {
  return [...(canvasNotes.get(snapshotId)?.entries() ?? [])]
    .map(([objectId, text]) => ({ objectId, text }))
    .sort((a, b) => (a.objectId < b.objectId ? -1 : a.objectId > b.objectId ? 1 : 0));
}

export const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <div class="studio-shell">
    <main id="viewer" class="canvas-stage" aria-label="Workspace canvas"></main>
    <aside id="reading-strip" class="reading-strip" aria-label="Reading of the selected object" hidden></aside>
    <dialog id="review-card-dialog" class="review-card-dialog" aria-labelledby="review-card-title"></dialog>
    <dialog id="legacy-note-dialog" class="legacy-note-dialog" aria-labelledby="legacy-note-title"></dialog>
    <aside id="board-drafts" class="board-drafts" aria-label="Unsaved board notes" aria-live="polite" hidden></aside>
    <div id="anchor-tip" class="anchor-tip" role="tooltip" hidden></div>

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
        <div class="dock-group" role="group" aria-label="Graph dimension">
          <button type="button" data-dimension="space" class="active">3D</button>
          <button type="button" data-dimension="logic">2D</button>
        </div>
        <span class="hud-sep" aria-hidden="true"></span>
        <div class="dock-group" role="group" aria-label="Board mode">
          <button type="button" data-board="design" class="active">Design</button>
          <button type="button" data-board="prototype">Prototype</button>
          <button type="button" data-board="inspect">Inspect</button>
        </div>
        <span class="hud-sep" aria-hidden="true"></span>
        <label class="snapshot-picker">
          <span class="sr-only">More views</span>
          <select id="more-view" aria-label="More views">
            <option value="">More</option>
            <option value="context">3D Context</option>
            <option value="flow">Flow</option>
            <option value="project">Project Map</option>
          </select>
        </label>
      </nav>

      <div class="hud-pill hud-top-right">
        <button type="button" id="open-review-cards" class="hud-btn" aria-label="Review cards">Cards</button>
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

    <section id="nodes-drawer" class="floating-drawer nodes-drawer" aria-label="Layers">
      <div class="drawer-head">
        <span class="eyebrow">Layers</span>
        <button type="button" id="close-nodes" class="icon-btn" aria-label="Close nodes panel">×</button>
      </div>
      <label class="layer-find">Find
        <input id="layer-find" type="search" aria-label="Find an object in this snapshot" placeholder="Name or id">
      </label>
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

export const viewer = document.querySelector<HTMLDivElement>('#viewer')!;
export const bottomDock = document.querySelector<HTMLDivElement>('#bottom-dock')!;
export const runtimePopover = document.querySelector<HTMLElement>('#runtime-popover')!;
export const inspectorEl = document.querySelector<HTMLElement>('#inspector')!;
export const inspectorHeader = document.querySelector<HTMLDivElement>('#inspector-header')!;
export const detail = document.querySelector<HTMLDivElement>('#detail')!;
export const linksPane = document.querySelector<HTMLDivElement>('#links-pane')!;
export const directLinksMount = document.querySelector<HTMLDivElement>('#direct-links-mount')!;
export const findingEditor = document.querySelector<HTMLElement>('#finding-editor')!;
export const impactPanel = document.querySelector<HTMLElement>('#impact-panel')!;
export const nodesDrawer = document.querySelector<HTMLElement>('#nodes-drawer')!;
export const toggleInspectorBtn = document.querySelector<HTMLButtonElement>('#toggle-inspector')!;
export const toggleNodesBtn = document.querySelector<HTMLButtonElement>('#toggle-nodes')!;
export const inspectorTriggerLabel = document.querySelector<HTMLSpanElement>('#inspector-trigger-label')!;

export const assemblyScope = () => ({ bundle: state.bundle, snapshotId: state.version.id });
export const canRunAssembly = () => state.version.capture == null && isAssemblySnapshot(state.previewMode, state.version);
export const currentRun = () => (canRunAssembly() ? assemblySessions.get(assemblyScope()) : undefined);

export function setInspectorOpen(open: boolean) {
  state.inspectorOpen = open;
  inspectorEl.hidden = !open;
  toggleInspectorBtn.setAttribute('aria-expanded', String(open));
  toggleInspectorBtn.classList.toggle('active', open);
}

export function setInspectorTab(tab: InspectorTab) {
  state.inspectorTab = tab;
  document.querySelectorAll<HTMLButtonElement>('[data-inspector-tab]').forEach(btn => {
    const active = btn.dataset.inspectorTab === tab;
    btn.setAttribute('aria-selected', String(active));
    btn.classList.toggle('active', active);
  });
  detail.hidden = tab !== 'overview';
  linksPane.hidden = tab !== 'links';
  findingEditor.hidden = tab !== 'finding' || !state.selected;
}

export function setNodesDrawerOpen(open: boolean) {
  state.nodesDrawerOpen = open;
  nodesDrawer.hidden = !open;
  toggleNodesBtn.setAttribute('aria-expanded', String(open));
  toggleNodesBtn.classList.toggle('active', open);
}

export function setRuntimePopoverOpen(open: boolean) {
  state.runtimePopoverOpen = open && canRunAssembly() && (state.mode === 'logic' || state.mode === 'context');
  runtimePopover.hidden = !state.runtimePopoverOpen;
  const chip = document.querySelector<HTMLButtonElement>('#dock-runtime-chip');
  if (chip) {
    chip.setAttribute('aria-expanded', String(state.runtimePopoverOpen));
    chip.classList.toggle('active', state.runtimePopoverOpen);
  }
}

toggleInspectorBtn.onclick = () => setInspectorOpen(!state.inspectorOpen);
export const cellsText = (cells: readonly Cell[]) => cells.map(([x, y]) => `[${x}, ${y}]`).join(', ');

export const nodeButton = (node: Node) => `<button type="button" data-node="${esc(node.id)}" aria-label="${esc(node.kind)}: ${esc(nodeCaption(node))}. ${esc(anchorHint(node))}"><i class="dot" style="background:${nodeColor(node)}"></i><span class="node-btn-label">${esc(nodeCaption(node))}</span><span class="node-btn-kind">${esc(node.kind)}</span></button>`;

export function nodeFor(index: number) {
  const ids = ['target:hero', 'target:cta', 'target:flow-review'];
  return state.version.nodes.find(n => n.id === ids[index]);
}


export const layers = ['Surface', 'Logic & architecture', 'Provenance & evidence'];
export const currentGraph = () => {
  const path = state.pathResult;
  const root = path?.status === 'found' && path.snapshotId === state.version.id && path.fromId === state.selected
    ? path.fromId
    : state.sliceRoot || state.selected;
  return pathGraph(state.version, root, state.filter, path);
};

// The stored result feeds one shared state; whichever view is mounted
// consumes it — a late response re-renders the open view instead of
// silently updating only the 3D scene.
