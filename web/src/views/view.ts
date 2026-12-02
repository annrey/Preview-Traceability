import { nodeCaption } from '../graph';
import { mermaidTargetIndex } from '../mermaid';
import { esc } from '../inspector';
import { state } from '../state';
import { wireAssembly } from './assembly';
import { appendScreenshotImport, renderCapture } from './capture-panel';
import { choose, wire } from './detail';
import { renderBottomDock } from './dock';
import { renderFinding } from './finding';
import { renderLogicMap, renderRelationships } from './graph-view';
import { clearImpact } from './impact-panel';
import { renderProjectMap } from './project';
import { canRunAssembly, currentGraph, detail, nodeButton, ui, viewer } from '../shell';
import { artifactCardMarkup, disposeSpace, renderSpaceView } from './space';
import { paintCanvasNotes, renderReading } from './reading-panel';
import { renderLayerTree } from './layers';
import { hideRecordedAnchor, showRecordedAnchor } from '../anchor-tip';

export async function renderView() {
  if (!state.bundle) return;
  ui.projectRequest?.abort();
  clearImpact();
  ui.generation++;
  const gen = ui.generation;
  ui.scene3D?.dispose();
  ui.scene3D = undefined;
  disposeSpace();
  viewer.className = `canvas-stage mode-${state.mode}`;
  document.querySelectorAll('[data-dimension]').forEach(b => b.classList.toggle('active', state.boardMode === 'design' && (b as HTMLElement).dataset.dimension === state.dimension));
  document.querySelectorAll('[data-board]').forEach(b => b.classList.toggle('active', (b as HTMLElement).dataset.board === state.boardMode));

  const targets = state.version.nodes.filter(n => n.kind === 'target');
  document.querySelector('#targets')!.innerHTML = state.version.nodes.map(nodeButton).join('');
  document.querySelector('#graph-relationships')!.innerHTML = '';

  const initial = state.holdEmptySelection
    ? ''
    : state.version.nodes.some(n => n.id === state.selected) ? state.selected : targets[0]?.id || state.version.nodes[0]?.id || '';
  state.selected = initial;
  if (!state.version.nodes.some(n => n.id === state.sliceRoot)) state.sliceRoot = state.selected;

  const isDemo = state.previewMode === 'assembly-demo' && state.version.capture == null;
  const isArchivedFinding = state.previewMode === 'archived-finding' || state.previewMode === 'portable-review';
  document.querySelector('#mode-badge')!.textContent = isDemo ? 'DEMO' : isArchivedFinding ? 'REVIEW ONLY' : 'READ-ONLY';
  document.querySelector('#mode-dot')!.classList.toggle('is-demo', isDemo);

  renderFinding();
  renderBottomDock();

  if (state.mode === 'html') {
    if (state.version.capture != null) {
      renderCapture();
    } else {
      viewer.innerHTML = `<div class="artboard-stage">${artifactCardMarkup()}</div>`;
      if (canRunAssembly()) wireAssembly();
      appendScreenshotImport(viewer, () => { void renderView(); });
    }
    renderBottomDock();
  }

  if (state.mode === 'project') renderProjectMap();

  if (state.mode === 'flow') {
    viewer.innerHTML = '<div class="artboard-stage"><div id="diagram" class="diagram"></div></div>';
    const diagram = document.querySelector<HTMLDivElement>('#diagram')!;
    try {
      const { default: mermaid } = await import('mermaid');
      if (gen !== ui.generation) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'dark',
        themeVariables: {
          primaryColor: '#162433',
          primaryTextColor: '#e5edf3',
          primaryBorderColor: '#d7b56a',
          lineColor: '#697e91',
          fontFamily: 'Inter, system-ui, sans-serif',
        },
      });
      const safeLabel = (s: string) => s.replace(/["<>\[\]{}]/g, '');
      const schematic = canRunAssembly() ? '\nconfirm["Confirm placement · Demo step"]\nn0 --> n1 --> n2 --> confirm' : '';
      const chart = 'flowchart TD\n' + targets.map((n, i) => `n${i}["${safeLabel(nodeCaption(n))}"]`).join('\n') + schematic;
      const result = await mermaid.render(`flow${gen}`, chart);
      if (gen !== ui.generation) return;
      diagram.innerHTML = result.svg;
      const renderedLabels = targets.map(n => safeLabel(nodeCaption(n)));
      let boundCount = 0;
      diagram.querySelectorAll<SVGGElement>('g.node').forEach(el => {
        const i = mermaidTargetIndex(el.id, el.textContent, renderedLabels);
        if (i === null) return;
        boundCount++;
        const nodeId = targets[i].id;
        el.dataset.node = nodeId;
        el.setAttribute('tabindex', '0');
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', nodeCaption(targets[i]));
        el.onkeydown = e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            choose(nodeId, true);
          }
        };
      });
      if (boundCount === 0 && targets.length > 0) {
        console.warn('Mermaid node binding failed: no rendered node matched a target.');
      }
    } catch {
      diagram.innerHTML = '<p class="muted">Mermaid renderer unavailable. The stable-ID flow remains usable below.</p>' + targets.map(n => `<button type="button" data-node="${esc(n.id)}">${esc(nodeCaption(n))}<small>${esc(n.id)}</small></button><span>↓</span>`).join('');
    }
  }

  if (state.mode === 'logic') {
    viewer.innerHTML = '<div class="artboard-stage"><div id="logic-map"></div></div>';
    renderLogicMap();
  }

  if (state.mode === 'space') {
    await renderSpaceView(gen);
  }

  if (state.mode === 'context') {
    viewer.innerHTML = '<div id="scene" class="scene-full"></div>';
    renderRelationships();
    wire();
    if (initial) choose(initial, false);
    try {
      const { mountScene3D } = await import('../scene3d');
      if (gen !== ui.generation) return;
      const mount = document.querySelector<HTMLDivElement>('#scene')!;
      ui.scene3D = mountScene3D(mount, id => choose(id, true), {
        onHover: (id, x, y) => showRecordedAnchor(id, x, y),
        onHoverEnd: () => hideRecordedAnchor(),
        camera: state.activeCamPreset,
      });
      ui.scene3D?.rebuild(currentGraph(), state.selected, 'none');
    } catch {
      if (gen === ui.generation) {
        document.querySelector('#scene')!.innerHTML = '<div class="artboard-stage"><div class="artboard-card empty-card">3D rendering is unavailable in this browser. Open Nodes to inspect relationships.</div></div>';
      }
    }
  }

  if (gen !== ui.generation) return;
  wire();
  paintCanvasNotes();
  renderLayerTree();
  if (state.selected) choose(state.selected, false);
  else {
    renderFinding();
    renderReading();
    detail.innerHTML = state.viewpointNote
      ? `<p class="warning">${esc(state.viewpointNote)}</p>`
      : '<p class="muted">No nodes in this snapshot.</p>';
    document.querySelector('#count')!.textContent = '00';
  }
}
