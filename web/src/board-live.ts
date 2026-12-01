import { boardDocument, type BoardNote, loadLocalBoard, loadServerBoard, saveLocalBoard, saveServerBoard, mergeBoardNotes } from './board';
import { esc } from './inspector';
import { state } from './state';
import { canvasNotes, canvasPins } from './shell';

const status = new Map<string, BoardNote['status']>();
const key = (snapshotId: string, objectId: string) => `${snapshotId}\n${objectId}`;

export function noteStatus(snapshotId: string, objectId: string): BoardNote['status'] {
  return status.get(key(snapshotId, objectId)) ?? 'open';
}

export function setNoteStatus(snapshotId: string, objectId: string, next: BoardNote['status']) {
  status.set(key(snapshotId, objectId), next);
}

export function captureNotes(): BoardNote[] {
  const notes: BoardNote[] = [];
  for (const [snapshotId, objects] of canvasNotes) {
    for (const [objectId, text] of objects) {
      notes.push({ snapshotId, objectId, text, status: noteStatus(snapshotId, objectId) });
    }
  }
  return notes.sort((a, b) => (a.snapshotId + a.objectId).localeCompare(b.snapshotId + b.objectId));
}

export function replaceNotes(notes: readonly BoardNote[]) {
  canvasNotes.clear();
  status.clear();
  for (const note of notes) {
    let objects = canvasNotes.get(note.snapshotId);
    if (!objects) {
      objects = new Map();
      canvasNotes.set(note.snapshotId, objects);
    }
    objects.set(note.objectId, note.text);
    let pins = canvasPins.get(note.snapshotId);
    if (!pins) {
      pins = new Set();
      canvasPins.set(note.snapshotId, pins);
    }
    pins.add(note.objectId);
    status.set(key(note.snapshotId, note.objectId), note.status);
  }
}

let timer = 0;

export function scheduleSave() {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => { void flushBoard(); }, 250);
}

export async function flushBoard() {
  const notes = captureNotes();
  saveLocalBoard(notes);
  await saveServerBoard(notes);
}

export async function hydrateBoard() {
  const server = await loadServerBoard();
  const local = loadLocalBoard();
  if (!server) {
    replaceNotes(local);
    return;
  }
  const merged = mergeBoardNotes(local, server);
  replaceNotes(merged);
  if (boardDocument(merged) !== boardDocument(mergeBoardNotes([], server))) {
    await flushBoard();
  }
}

export function taskListMarkup(): string {
  const notes = captureNotes().filter(note => note.snapshotId === state.version.id);
  const rows = notes.map(note => `<li><label><input type="checkbox" data-task="${esc(note.objectId)}" ${note.status === 'handled' ? 'checked' : ''}> <code>${esc(note.objectId)}</code> ${esc(note.text.trim() || 'Empty note')}</label></li>`).join('');
  return `<section class="annotation-tasks"><h3>Annotation tasks</h3><p class="muted">Checking an item records that it was handled. It does not confirm a code link.</p>${rows ? `<ul>${rows}</ul>` : '<p class="muted">No notes on this snapshot yet.</p>'}</section>`;
}
