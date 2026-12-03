import { fixtureCore, type AssemblyRun } from '../assembly';
import { esc } from '../inspector';
import { cellsText, currentRun, runtimePopover } from '../shell';
import { state } from '../state';

function observations(run?: AssemblyRun) {
  return `<h3>Runtime observations</h3>
      ${run ? `<p><code>${esc(run.id)}</code> <span>${esc(state.version.label)}</span></p><ol>${run.observations.map(o => `<li><strong>Candidate ${esc(o.candidate.id)}:</strong> ${o.result === 'placed' ? 'Placed' : o.result === 'overlap' ? `Rejected: overlaps the core at ${cellsText(o.overlaps)}` : 'Rejected: no shared edge'} <code>${cellsText(o.candidate.cells)}</code></li>`).join('')}</ol>
      <p><strong>Occupied cells:</strong> <code>${cellsText(run.occupied)}</code></p>` : '<p>No run for this snapshot. Start Auto-assemble in the prototype.</p>'}
      <p class="runtime-disclaimer">Local execution only. Not linked to Codex or archived development evidence.</p>`;
}

export function paintAssemblySurface() {
  const board = document.querySelector('#assembly-board');
  const summary = document.querySelector('#runtime-observations');
  const run = currentRun();
  if (board) {
    const core = run?.core ?? fixtureCore;
    board.innerHTML = [0, 1, 2].map(x => {
      const placed = run?.installed?.cells.some(([cx, cy]) => x === cx && cy === 0);
      const isCore = core.some(([cx, cy]) => x === cx && cy === 0);
      return `<li class="${isCore ? 'core' : placed ? 'installed' : 'vacant'}"><strong>${isCore ? 'Core' : placed ? `Part ${esc(run!.installed!.id)}` : 'Empty'}</strong><code>[${x}, 0]</code></li>`;
    }).join('');
  }
  if (summary) summary.innerHTML = observations(run);
  const start = document.querySelector<HTMLButtonElement>('#run-assembly');
  const reset = document.querySelector<HTMLButtonElement>('#reset-assembly');
  if (start) {
    start.disabled = state.canvasTool === 'use' && !!run;
    start.classList.toggle('tool-inactive', state.canvasTool !== 'use');
    start.title = state.canvasTool === 'use' ? '' : 'Select or pin only — switch to Use to run';
  }
  if (reset) reset.disabled = state.canvasTool !== 'use' || !run;
}

export function paintRuntimeDock() {
  const run = currentRun();
  runtimePopover.innerHTML = observations(run);
  const chip = document.querySelector<HTMLButtonElement>('#dock-runtime-chip');
  if (chip) {
    chip.textContent = run ? `Run ${run.id} · Part ${run.installed?.id ?? 'none'} ▾` : 'Runtime ▾';
    chip.classList.toggle('has-run', !!run);
  }
}
