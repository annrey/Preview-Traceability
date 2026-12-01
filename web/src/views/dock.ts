import { type CanvasTool } from '../canvas';
import { type GraphFilter, type Node, nodeColor } from '../graph';
import { kindCounts } from '../graph-reading';
import { esc } from '../inspector';
import { type CameraPreset } from '../scene3d';
import { state } from '../state';
import { renderAssembly } from './assembly';
import { choose, reflectSelection } from './detail';
import { renderLogicMap, renderRelationships } from './graph-view';
import { bottomDock, canRunAssembly, canvasPins, currentGraph, pinned, setRuntimePopoverOpen, ui, viewer } from '../shell';

export function renderBottomDock() {
  if (state.mode === 'html' || state.mode === 'space') {
    setRuntimePopoverOpen(false);
    const runnable = canRunAssembly();
    if (!runnable && state.canvasTool === 'use') state.canvasTool = 'select';
    const count = canvasPins.get(state.version.id)?.size ?? 0;
    const hint = (runnable ? '' : 'Read-only · ') + (state.canvasTool === 'use' ? 'Interact with prototype'
      : state.canvasTool === 'select' ? 'Inspect mapped object' : 'Pin & log finding');
    bottomDock.innerHTML = `
      <div class="dock-group" role="group" aria-label="Canvas tools">
        <button type="button" data-canvas-tool="use" ${!runnable ? 'disabled' : ''} aria-pressed="${state.canvasTool === 'use'}">Use</button>
        <button type="button" data-canvas-tool="select" aria-pressed="${state.canvasTool === 'select'}">Select</button>
        <button type="button" data-canvas-tool="mark" aria-pressed="${state.canvasTool === 'mark'}">Mark</button>
      </div>
      <span class="hud-sep" aria-hidden="true"></span>
      <span id="canvas-hint" class="dock-hint">${esc(hint)}</span>
      <span id="canvas-count" class="dock-pin-count" role="status">${count} ${count === 1 ? 'pin' : 'pins'}</span>
    `;
    bottomDock.querySelectorAll<HTMLButtonElement>('[data-canvas-tool]').forEach(btn => {
      btn.onclick = () => {
        if (btn.disabled) return;
        state.canvasTool = btn.dataset.canvasTool as CanvasTool;
        renderBottomDock();
        if (canRunAssembly()) renderAssembly();
      };
    });
    viewer.querySelectorAll<HTMLElement>('.canvas-pin-target').forEach(target =>
      target.classList.toggle('canvas-pinned', pinned(target.dataset.node!)));
    viewer.querySelectorAll<HTMLElement>('[data-canvas-action]').forEach(reflectSelection);
    return;
  }

  if (state.mode === 'logic' || state.mode === 'context') {
    const cameraButtons = state.mode === 'context' ? `
      <span class="hud-sep" aria-hidden="true"></span>
      <div class="dock-group" role="group" aria-label="3D camera presets">
        <button type="button" data-cam-preset="hero" aria-pressed="${state.activeCamPreset === 'hero'}">3D</button>
        <button type="button" data-cam-preset="top" aria-pressed="${state.activeCamPreset === 'top'}">Top</button>
        <button type="button" data-cam-preset="focus" aria-pressed="${state.activeCamPreset === 'focus'}">Focus</button>
      </div>
    ` : '';
    const runtimeBadge = canRunAssembly() ? `<span class="hud-sep" aria-hidden="true"></span><button type="button" id="dock-runtime-chip" class="dock-chip" aria-expanded="${state.runtimePopoverOpen}" aria-controls="runtime-popover"></button>` : '';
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
      <span id="graph-legend" class="dock-legend"></span>
      ${cameraButtons}
      ${runtimeBadge}
    `;
    const select = bottomDock.querySelector<HTMLSelectElement>('#graph-filter')!;
    select.value = state.filter;
    select.onchange = () => {
      state.filter = select.value as GraphFilter;
      if (state.mode === 'logic') renderLogicMap();
      else {
        renderRelationships();
        ui.scene3D?.rebuild(currentGraph(), state.selected, 'fit');
      }
      choose(state.selected, false);
    };
    bottomDock.querySelectorAll<HTMLButtonElement>('[data-cam-preset]').forEach(btn => {
      btn.onclick = () => {
        state.activeCamPreset = btn.dataset.camPreset as CameraPreset;
        ui.scene3D?.setPreset(state.activeCamPreset);
        bottomDock.querySelectorAll<HTMLButtonElement>('[data-cam-preset]').forEach(other =>
          other.setAttribute('aria-pressed', String(other === btn)));
      };
    });
    const runtimeBtn = bottomDock.querySelector<HTMLButtonElement>('#dock-runtime-chip');
    if (runtimeBtn) runtimeBtn.onclick = () => setRuntimePopoverOpen(!state.runtimePopoverOpen);
    renderAssembly();
    setRuntimePopoverOpen(state.runtimePopoverOpen);
    return;
  }

  setRuntimePopoverOpen(false);

  if (state.mode === 'flow') {
    const targets = state.version.nodes.filter(n => n.kind === 'target');
    const legend = kindCounts(targets).map(row => {
      const swatch = nodeColor({ id: '', label: '', kind: row.kind } as Node);
      return `<span><i class="dot" style="background:${swatch}"></i>${esc(row.kind)} ${row.count}</span>`;
    }).join('');
    const noun = targets.length === 1 ? 'target' : 'targets';
    bottomDock.innerHTML = `<span class="dock-hint">Flow · ${targets.length} ${noun}</span><div class="dock-legend">${legend}</div>`;
    return;
  }

  bottomDock.innerHTML = `
    <div class="dock-legend">
      <span><i class="dot target"></i>Target</span>
      <span><i class="dot decision"></i>Decision</span>
      <span><i class="dot evidence"></i>Evidence</span>
    </div>
  `;
}
