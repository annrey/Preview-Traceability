import { type BoardNote, type NoteAnchor, type NoteValue, loadLocalBoard, loadServerBoard, normalizeBoardDigest, noteKey, readLegacyBoard, sameNote, saveBoardEdit } from './board';
import { esc } from './inspector';
import { state } from './state';
import { canvasNotes, canvasPins } from './shell';

const status = new Map<string, BoardNote['status']>();
const key = (snapshotId: string, objectId: string) => noteKey({ snapshotId, objectId });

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
  canvasPins.clear();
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

type Draft = NoteAnchor & {
  base: NoteValue;
  next: NoteValue;
  outcome: 'pending' | 'conflict' | 'unavailable';
  current?: NoteValue;
};

let scope: string | undefined;
let useServer = false;
let authorityLoaded = false;
const committed = new Map<string, NoteValue>();
const drafts = new Map<string, Draft>();
const timers = new Map<string, number>();
const running = new Set<string>();
const draftKey = () => `pt-board-drafts-v1:${useServer ? 'server' : 'local'}:${scope}`;

function rememberDrafts() {
  if (!scope) return false;
  try {
    if (drafts.size) sessionStorage.setItem(draftKey(), JSON.stringify([...drafts.values()]));
    else sessionStorage.removeItem(draftKey());
    return true;
  } catch {
    return false;
  }
}

function displayNote({ snapshotId, objectId }: NoteAnchor, value: NoteValue) {
  const k = key(snapshotId, objectId);
  if (!value) {
    canvasNotes.get(snapshotId)?.delete(objectId);
    canvasPins.get(snapshotId)?.delete(objectId);
    status.delete(k);
    return;
  }
  if (!canvasNotes.has(snapshotId)) canvasNotes.set(snapshotId, new Map());
  if (!canvasPins.has(snapshotId)) canvasPins.set(snapshotId, new Set());
  canvasNotes.get(snapshotId)?.set(objectId, value.text);
  canvasPins.get(snapshotId)?.add(objectId);
  status.set(k, value.status);
}

function paintDrafts() {
  const mount = document.querySelector<HTMLElement>('#board-drafts')!;
  const visible = [...drafts.values()].filter(draft => draft.outcome !== 'pending');
  mount.hidden = !visible.length;
  mount.replaceChildren();
  for (const draft of visible) {
    const row = document.createElement('section');
    const heading = document.createElement('strong');
    heading.textContent = draft.outcome === 'conflict' ? 'Note conflict' : 'Note not saved';
    const identity = document.createElement('p');
    identity.textContent = `${draft.snapshotId} / ${draft.objectId}`;
    const describe = (value: NoteValue) => value ? `[${value.status}] ${value.text || '(empty note)'}` : '(no note)';
    const mine = document.createElement('p');
    mine.textContent = `Your draft: ${describe(draft.next)}`;
    row.append(heading, identity, mine);
    if (draft.outcome === 'conflict') {
      const current = document.createElement('p');
      current.textContent = `Saved version: ${describe(draft.current ?? null)}`;
      row.append(current);
    }
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = draft.outcome === 'conflict' ? 'Save my draft' : 'Retry save';
    const k = noteKey(draft);
    retry.onclick = () => {
      if (draft.outcome === 'conflict') draft.base = draft.current ?? null;
      draft.outcome = 'pending';
      rememberDrafts();
      paintDrafts();
      void writeDraft(k);
    };
    row.append(retry);
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.textContent = draft.outcome === 'conflict' ? 'Keep saved version' : 'Discard draft';
    discard.onclick = () => {
      const value = draft.outcome === 'conflict' ? draft.current ?? null : committed.get(k) ?? null;
      committed.set(k, value);
      displayNote(draft, value);
      drafts.delete(k);
      rememberDrafts();
      paintDrafts();
      window.dispatchEvent(new Event('board-note-replaced'));
    };
    row.append(discard);
    mount.append(row);
  }
}

async function writeDraft(k: string) {
  const draft = drafts.get(k);
  if (!draft || !scope || draft.outcome !== 'pending' || running.has(k)) return;
  running.add(k);
  const next = draft.next;
  const anchor = { snapshotId: draft.snapshotId, objectId: draft.objectId };
  // If the initial load failed, we do not know which value was displayed.
  // A retry can prove an empty/matching note, but never auto-overwrite any other value.
  const result = await saveBoardEdit(scope, useServer, anchor, draft.base, next);
  running.delete(k);
  if (result.kind === 'saved') {
    committed.set(k, next);
    if (sameNote(draft.next, next)) drafts.delete(k);
    else draft.base = next;
  } else {
    draft.outcome = result.kind;
    if (result.kind === 'conflict') {
      draft.current = result.current;
      committed.set(k, result.current);
    }
  }
  rememberDrafts();
  paintDrafts();
  if (drafts.get(k)?.outcome === 'pending' && !timers.has(k)) void writeDraft(k);
  return result;
}

export function scheduleSave(snapshotId: string, objectId: string, immediate = false) {
  if (!scope) return;
  const anchor = { snapshotId, objectId };
  const k = noteKey(anchor);
  const text = canvasNotes.get(snapshotId)?.get(objectId);
  const next = text === undefined ? null : { text, status: noteStatus(snapshotId, objectId) };
  const existing = drafts.get(k);
  if (!existing && authorityLoaded && sameNote(committed.get(k) ?? null, next)) return;
  const draft: Draft = existing ?? { ...anchor, base: committed.get(k) ?? null, next, outcome: 'pending' };
  draft.next = next;
  drafts.set(k, draft);
  const preserved = rememberDrafts();
  if (!preserved && draft.outcome === 'pending') immediate = true;
  window.clearTimeout(timers.get(k));
  timers.delete(k);
  if (draft.outcome !== 'pending') {
    paintDrafts();
    return;
  }
  if (immediate) return writeDraft(k);
  timers.set(k, window.setTimeout(() => {
    timers.delete(k);
    void writeDraft(k);
  }, 250));
}

export async function hydrateBoard(server: boolean) {
  scope = normalizeBoardDigest(state.bundleSha256);
  useServer = server;
  if (!scope) return;
  const notes = server ? await loadServerBoard(scope) : loadLocalBoard(scope);
  authorityLoaded = notes !== null;
  replaceNotes(notes ?? []);
  for (const note of notes ?? []) committed.set(noteKey(note), { text: note.text, status: note.status });
  try {
    const stored: Draft[] = JSON.parse(sessionStorage.getItem(draftKey()) ?? '[]');
    for (const draft of stored) {
      drafts.set(noteKey(draft), draft);
      displayNote(draft, draft.next);
    }
  } catch {
    // Some browser modes disable session storage.
  }
  paintDrafts();
  for (const [k, draft] of drafts) if (draft.outcome === 'pending') void writeDraft(k);
}

export async function listLegacyNotes() {
  if (!scope) return { rows: [], partial: true };
  return readLegacyBoard(scope, useServer);
}

export async function claimLegacyNote(digest: string, anchor: NoteAnchor, note: BoardNote) {
  if (scope !== digest || state.version.id !== anchor.snapshotId || state.selected !== anchor.objectId ||
      !state.version.nodes.some(node => node.id === anchor.objectId)) return 'wrong-target';
  const k = noteKey(anchor);
  if (committed.get(k) || drafts.has(k)) return 'occupied';
  displayNote(anchor, { text: note.text, status: note.status });
  const result = await scheduleSave(anchor.snapshotId, anchor.objectId, true);
  window.dispatchEvent(new Event('board-note-replaced'));
  return result?.kind ?? 'unavailable';
}

export function taskListMarkup(): string {
  const notes = captureNotes().filter(note => note.snapshotId === state.version.id);
  const rows = notes.map(note => `<li><label><input type="checkbox" data-task="${esc(note.objectId)}" ${note.status === 'handled' ? 'checked' : ''}> <code>${esc(note.objectId)}</code> ${esc(note.text.trim() || 'Empty note')}</label></li>`).join('');
  return `<section class="annotation-tasks"><h3>Annotation tasks</h3><p class="muted">Checking an item records that it was handled. It does not confirm a code link.</p>${rows ? `<ul>${rows}</ul>` : '<p class="muted">No notes on this snapshot yet.</p>'}<button type="button" id="review-legacy-notes">Review old notes</button></section>`;
}
