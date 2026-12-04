import { assemblySessions } from '../assembly-sessions';
import { paintAssemblySurface, paintRuntimeDock } from './assembly-presentation';
import { nodeCaption } from '../graph';
import { mermaidTargetIndex } from '../mermaid';
import { esc } from '../inspector';
import { state } from '../state';
import { activateCanvas, wireAssembly } from './assembly';
import { appendScreenshotImport, renderCapture } from './capture-panel';
import { renderDetail } from './detail';
import { bindObjectComparison, bindObjectSelection, choose, reflectSelection } from './selection-actions';
import { renderBottomDock } from './dock';
import { renderFinding } from './finding';
import { focusLogicSelection, renderLogicMap, renderRelationships } from './graph-view';
import { clearImpact, renderImpactControl } from './impact-panel';
import { bindPathPresentation, pathQuery, renderPathPanel } from './paths';
import { renderProjectMap } from './project';
import { canRunAssembly, currentGraph, detail, linksPane, nodesDrawer, nodeButton, setInspectorOpen, ui, viewer } from '../shell';
import { artifactCardMarkup, disposeSpace, refreshSpaceCompare, renderSpaceView, spaceOptions, syncSpaceCompareChrome } from './space';
import { paintCanvasNotes, renderReading } from './reading-panel';
import { renderLayerTree } from './layers';
import { hideRecordedAnchor, showRecordedAnchor } from '../anchor-tip';

assemblySessions.subscribe(({ scope }) => {
  if (!canRunAssembly() || scope.bundle !== state.bundle || scope.snapshotId !== state.version.id) return;
  paintAssemblySurface();
  paintRuntimeDock();
  renderFinding();
});

bindPathPresentation(reason => {
  if (state.mode === 'logic') {
    if (reason === 'replay') viewer.querySelector('#logic-map svg')?.dispatchEvent(new Event('trace-replay'));
    else renderLogicMap();
  } else if (state.mode === 'space') {
    if (reason !== 'replay') {
      renderRelationships();
      ui.spaceHandle?.update(spaceOptions());
    }
    if (reason !== 'querying' && state.pathResult?.status === 'found'
      && !matchMedia('(prefers-reduced-motion: reduce)').matches) ui.spaceHandle?.frameTrace();
  } else if (state.mode === 'context' && reason === 'resolved') {
    renderRelationships();
    ui.scene3D?.rebuild(currentGraph(), state.selected, 'none');
  }
});

bindObjectSelection((id, openDetails, source) => {
  if (!state.version.nodes.some(node => node.id === id)) return;
  const changed = state.selected !== id;
  const clearedPath = changed && state.pathResult?.status === 'found';
  if (changed) { state.pathResult = null; pathQuery.invalidate(); }
  const fromLinks = !!source?.closest('#links-pane');
  const focusRegion = source?.closest('#viewer') ? viewer
    : source?.closest('#detail') ? detail
    : source?.closest('#nodes-drawer') ? nodesDrawer
    : undefined;
  const fromLayers = !!source?.closest('#targets');
  const rerooted = fromLayers && state.sliceRoot !== id;
  const oldCompareBase = state.compareBase;
  if (rerooted) state.sliceRoot = id;
  state.selected = id;
  state.holdEmptySelection = false;
  renderDetail();
  renderImpactControl();
  renderFinding();
  if (openDetails) setInspectorOpen(true);
  if ((changed || rerooted) && state.mode === 'logic') {
    renderPathPanel();
    renderLogicMap();
    if (fromLayers) focusLogicSelection();
  }
  if ((changed || rerooted) && state.mode === 'context') {
    renderRelationships();
    ui.scene3D?.rebuild(currentGraph(), state.selected, fromLayers ? 'focus' : 'none');
  }
  if ((changed || rerooted) && state.mode === 'space') {
    renderPathPanel();
    renderRelationships();
    if (rerooted || clearedPath || oldCompareBase !== state.compareBase) ui.spaceHandle?.update(spaceOptions());
    else ui.spaceHandle?.select(state.selected);
    if (fromLayers) ui.spaceHandle?.flyTo(state.selected);
    syncSpaceCompareChrome();
  }
  document.querySelectorAll<HTMLElement | SVGElement>('[data-node]').forEach(reflectSelection);
  if (source?.closest('#targets')) source.scrollIntoView({ block: 'nearest' });
  if (source && !source.isConnected && focusRegion) {
    Array.from(focusRegion.querySelectorAll<HTMLElement | SVGElement>('[data-node]')).find(el => el.dataset.node === id)?.focus();
  } else if (source && !source.isConnected && fromLinks) {
    if (state.inspectorTab === 'links' && !linksPane.hidden) linksPane.focus();
    else if (!detail.hidden) detail.focus();
  }
});

bindObjectComparison((snapshotId, source) => {
  state.compareBase = snapshotId;
  state.compareBaseObjectId = state.selected;
  const restoreFocus = source.id === 'compare-base' && source === document.activeElement;
  renderDetail();
  if (state.mode === 'space') {
    refreshSpaceCompare();
    renderRelationships();
  }
  if (restoreFocus) detail.querySelector<HTMLSelectElement>('#compare-base')?.focus();
});

// One listener also handles links added by async impact lookup and other repainting views.
// Capture hotspots and runnable controls retain their dedicated action routing.
document.addEventListener('click', event => {
  if (event.defaultPrevented || !(event.target instanceof Element) || !state.bundle) return;
  const element = event.target.closest<HTMLElement | SVGElement>('[data-node]');
  if (!element || element.matches('[data-canvas-action], [data-capture-hit]')) return;
  const id = element.dataset.node;
  if (!id) return;
  if ((state.mode === 'html' || state.mode === 'space') && viewer.contains(element)) {
    activateCanvas(id, undefined, element);
  } else {
    choose(id, true, element);
  }
});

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
  const isArchivedFinding = state.previewMode === 'archived-finding';
  document.querySelector('#mode-badge')!.textContent = isDemo ? 'DEMO' : isArchivedFinding ? 'ARCHIVED' : 'READ-ONLY';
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
            choose(nodeId, true, el);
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
    viewer.innerHTML = '<div class="artboard-stage logic-stage"><section id="path-panel" class="path-panel logic-path-panel" aria-label="Path query"></section><div id="logic-map"></div></div>';
    renderPathPanel();
    renderLogicMap();
  }

  if (state.mode === 'space') {
    await renderSpaceView(gen);
  }

  if (state.mode === 'context') {
    viewer.innerHTML = '<div id="scene" class="scene-full"></div>';
    renderRelationships();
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
