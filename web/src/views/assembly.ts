import { assemble, fixtureCore, newRunId } from '../assembly';
import { resolveCanvasIntent } from '../canvas';
import { esc } from '../inspector';
import { state } from '../state';
import { choose, inspectLogic } from './detail';
import { renderBottomDock } from './dock';
import { renderFinding } from './finding';
import { canRunAssembly, canvasPins, cellsText, currentRun, findingEditor, notesFor, runs, runtimePopover, setInspectorOpen, setInspectorTab, ui } from '../shell';
import { paintCanvasNotes } from './reading-panel';
import { scheduleSave } from '../board-live';

export function renderAssembly() {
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
      ${run ? `<p><code>${esc(run.id)}</code> <span>${esc(state.version.label)}</span></p><ol>${run.observations.map(o => `<li><strong>Candidate ${esc(o.candidate.id)}:</strong> ${o.result === 'placed' ? 'Placed' : o.result === 'overlap' ? `Rejected: overlaps the core at ${cellsText(o.overlaps)}` : 'Rejected: no shared edge'} <code>${cellsText(o.candidate.cells)}</code></li>`).join('')}</ol>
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
    start.disabled = state.canvasTool === 'use' && !!run;
    start.classList.toggle('tool-inactive', state.canvasTool !== 'use');
    start.title = state.canvasTool === 'use' ? '' : 'Select or pin only — switch to Use to run';
  }
  if (reset) reset.disabled = state.canvasTool !== 'use' || !run;
}

export function wireAssembly() {
  const start = document.querySelector<HTMLButtonElement>('#run-assembly')!;
  const reset = document.querySelector<HTMLButtonElement>('#reset-assembly')!;
  start.onclick = () => activateCanvas(start.dataset.node, () => {
    if (currentRun()) return;
    const id = newRunId();
    runs.set(state.version.id, assemble(id, state.version.id));
    renderAssembly();
    renderFinding();
    reset.focus();
  });
  reset.onclick = () => activateCanvas(undefined, () => {
    if (!currentRun()) return;
    runs.delete(state.version.id);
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

export function activateCanvas(id?: string, action?: () => void) {
  if (state.mode !== 'html' && state.mode !== 'space') return;
  const intent = resolveCanvasIntent(state.previewMode === 'portable-review' ? 'select' : state.canvasTool, !!action && canRunAssembly());
  if (intent === 'run') {
    action?.();
    return;
  }
  if (!id || !state.version.nodes.some(node => node.id === id)) return;
  if (intent === 'mark') {
    const notes = notesFor(state.version.id);
    let pins = canvasPins.get(state.version.id);
    if (!pins) {
      pins = new Set();
      canvasPins.set(state.version.id, pins);
    }
    if (!notes.has(id)) notes.set(id, '');
    pins.add(id);
    paintCanvasNotes();
    scheduleSave();
    if (state.bundleSha256) {
      ui.pendingMarkedAnchor = { snapshotId: state.version.id, objectId: id, digest: state.bundleSha256 };
      ui.renderedFindingKey = '';
    }
  }
  choose(id, true);
  if (intent === 'mark') {
    renderBottomDock();
    setInspectorOpen(true);
    setInspectorTab('finding');
    findingEditor.querySelector<HTMLInputElement>('[name="title"]')?.focus();
  }
}
