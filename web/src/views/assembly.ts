import { assemblySessions } from '../assembly-sessions';
import { resolveCanvasIntent } from '../canvas';
import { state } from '../state';
import { choose, type SelectionSource } from './selection-actions';

import { paintAssemblySurface } from './assembly-presentation';
import { renderBottomDock } from './dock';
import { assemblyScope, canRunAssembly, canvasPins, findingEditor, notesFor, setInspectorOpen, setInspectorTab } from '../shell';
import { paintCanvasNotes } from './reading-panel';
import { scheduleSave, setNoteStatus } from '../board-live';

export function inspectLogic() {
  document.querySelector<HTMLButtonElement>('[data-dimension="logic"]')!.click();
  document.querySelector<HTMLSelectElement>('#graph-filter')?.focus();
}

export function wireAssembly() {
  const start = document.querySelector<HTMLButtonElement>('#run-assembly')!;
  const reset = document.querySelector<HTMLButtonElement>('#reset-assembly')!;
  start.onclick = () => activateCanvas(start.dataset.node, () => {
    if (assemblySessions.start(assemblyScope())) reset.focus();
  });
  reset.onclick = () => activateCanvas(undefined, () => {
    if (assemblySessions.reset(assemblyScope())) start.focus();
  });
  const inspect = document.querySelector<HTMLButtonElement>('#inspect-logic')!;
  inspect.onclick = () => activateCanvas(inspect.dataset.node, () => {
    choose(inspect.dataset.node!, true);
    inspectLogic();
  });
  paintAssemblySurface();
}

export function activateCanvas(id?: string, action?: () => void, source?: SelectionSource) {
  if (state.mode !== 'html' && state.mode !== 'space') return;
  const intent = resolveCanvasIntent(state.canvasTool, !!action && canRunAssembly());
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
    if (!notes.has(id)) {
      notes.set(id, '');
      setNoteStatus(state.version.id, id, 'open');
    }
    pins.add(id);
    paintCanvasNotes();
    scheduleSave(state.version.id, id);
  }
  choose(id, true, source);
  if (intent === 'mark') {
    renderBottomDock();
    setInspectorOpen(true);
    setInspectorTab('finding');
    findingEditor.querySelector<HTMLInputElement>('[name="title"]')?.focus();
  }
}
