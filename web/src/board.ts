// Workbench-owned board notes. They survive reload. Marking a note
// handled records that a person looked at it. It does not confirm a link.

export type NoteStatus = 'open' | 'handled';

export type BoardNote = {
  snapshotId: string;
  objectId: string;
  text: string;
  status: NoteStatus;
};

export type AnnotationTask = { handled: boolean; confirmsEdge: false };

// The unscoped pt-board-v1 key is not used for normal board reads or writes.
// Only explicit legacy recovery may read its notes.
export function normalizeBoardDigest(value: string | undefined | null): string | undefined {
  return value && /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : undefined;
}

export function storageKey(digest: string): string {
  return `pt-board-v1:${digest}`;
}

export function boardGroup(kind: string): 'frontend' | 'backend' {
  return kind === 'target' || kind === 'component' ? 'frontend' : 'backend';
}

export function taskFromNote(note: Pick<BoardNote, 'status'>): AnnotationTask {
  return { handled: note.status === 'handled', confirmsEdge: false };
}

export function layerQueryMatch(caption: string, id: string, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return caption.toLocaleLowerCase().includes(needle) || id.toLocaleLowerCase().includes(needle);
}

export function adoptViewpointNote(
  notes: readonly BoardNote[],
  snapshotId: string,
  objectId: string,
  text: string,
): { notes: BoardNote[]; outcome: 'absent' | 'kept' | 'adopted' } {
  const trimmed = text.trim().slice(0, 280);
  if (!trimmed) return { notes: [...notes], outcome: 'absent' };
  const index = notes.findIndex(note => note.snapshotId === snapshotId && note.objectId === objectId);
  if (index >= 0 && notes[index].text.trim()) return { notes: [...notes], outcome: 'kept' };
  if (index >= 0) {
    const next = notes.map((note, i) => i === index ? { ...note, text: trimmed } : note);
    return { notes: next, outcome: 'adopted' };
  }
  return {
    notes: [...notes, { snapshotId, objectId, text: trimmed, status: 'open' }],
    outcome: 'adopted',
  };
}

export type NoteAnchor = Pick<BoardNote, 'snapshotId' | 'objectId'>;
export type NoteValue = Pick<BoardNote, 'text' | 'status'> | null;

export function noteKey(anchor: NoteAnchor): string {
  return JSON.stringify([anchor.snapshotId, anchor.objectId]);
}

export function boardValue(notes: readonly BoardNote[], anchor: NoteAnchor): NoteValue {
  const note = notes.find(note => noteKey(note) === noteKey(anchor));
  return note ? { text: note.text, status: note.status } : null;
}

export function sameNote(a: NoteValue, b: NoteValue): boolean {
  return a?.text === b?.text && a?.status === b?.status;
}

export function applyBoardEdit(notes: readonly BoardNote[], anchor: NoteAnchor, base: NoteValue, next: NoteValue):
  | { kind: 'unchanged' }
  | { kind: 'conflict'; current: NoteValue }
  | { kind: 'changed'; notes: BoardNote[] } {
  const current = boardValue(notes, anchor);
  if (sameNote(current, next)) return { kind: 'unchanged' };
  if (!sameNote(current, base)) return { kind: 'conflict', current };
  const updated = notes.filter(note => noteKey(note) !== noteKey(anchor));
  if (next) updated.push({ ...anchor, ...next });
  return { kind: 'changed', notes: updated };
}

export type BoardSaveResult =
  | { kind: 'saved' }
  | { kind: 'conflict'; current: NoteValue }
  | { kind: 'unavailable' };

export function parseBoard(raw: string): BoardNote[] {
  try {
    const parsed = JSON.parse(raw) as { notes?: unknown };
    if (!Array.isArray(parsed?.notes)) return [];
    return parsed.notes.flatMap(item => {
      if (!item || typeof item !== 'object') return [];
      const note = item as Partial<BoardNote> & { confirmsEdge?: boolean };
      if (note.confirmsEdge === true) return [];
      if (typeof note.snapshotId !== 'string' || typeof note.objectId !== 'string') return [];
      const text = typeof note.text === 'string' ? note.text.slice(0, 280) : '';
      const status: NoteStatus = note.status === 'handled' ? 'handled' : 'open';
      return [{ snapshotId: note.snapshotId, objectId: note.objectId, text, status }];
    });
  } catch {
    return [];
  }
}

export function boardDocument(notes: readonly BoardNote[]): string {
  return JSON.stringify({ schemaVersion: 1, notes }, null, 2);
}

export function loadLocalBoard(digest: string | undefined): BoardNote[] {
  const scope = normalizeBoardDigest(digest);
  if (!scope) return [];
  try {
    return parseBoard(localStorage.getItem(storageKey(scope)) ?? '');
  } catch {
    return [];
  }
}

export function saveLocalBoard(digest: string | undefined, notes: readonly BoardNote[]): boolean {
  const scope = normalizeBoardDigest(digest);
  if (!scope) return false;
  try {
    localStorage.setItem(storageKey(scope), boardDocument(notes));
    return true;
  } catch {
    // A disabled or full local store must not prevent server persistence.
    return false;
  }
}

async function readServerBoard(digest: string): Promise<{ notes: BoardNote[]; etag: string } | null> {
  const response = await fetch(`/api/board/${digest}`, { cache: 'no-store', headers: { Accept: 'application/json' } });
  const etag = response.headers.get('etag');
  if (!response.ok || !etag) return null;
  const raw = await response.text();
  const document = JSON.parse(raw);
  if (document?.schemaVersion !== 1 || !Array.isArray(document.notes)) return null;
  return { notes: parseBoard(raw), etag };
}

export async function loadServerBoard(digest: string): Promise<BoardNote[] | null> {
  try {
    return (await readServerBoard(digest))?.notes ?? null;
  } catch {
    return null;
  }
}

export async function saveBoardEdit(
  digest: string, server: boolean, anchor: NoteAnchor, base: NoteValue, next: NoteValue,
): Promise<BoardSaveResult> {
  try {
    if (!normalizeBoardDigest(digest)) return { kind: 'unavailable' };
    if (!server) {
      if (!navigator.locks) return { kind: 'unavailable' };
      return await navigator.locks.request(storageKey(digest), () => {
        // Read inside the lock. A failed read must never become an empty board write.
        const raw = localStorage.getItem(storageKey(digest));
        const document = raw === null ? null : JSON.parse(raw);
        if (raw !== null && !Array.isArray(document?.notes)) return { kind: 'unavailable' };
        const edit = applyBoardEdit(raw === null ? [] : parseBoard(raw), anchor, base, next);
        if (edit.kind === 'conflict') return edit;
        if (edit.kind === 'changed' && !saveLocalBoard(digest, edit.notes)) return { kind: 'unavailable' };
        return { kind: 'saved' };
      });
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      const board = await readServerBoard(digest);
      if (!board) return { kind: 'unavailable' };
      const edit = applyBoardEdit(board.notes, anchor, base, next);
      if (edit.kind === 'conflict') return edit;
      if (edit.kind === 'unchanged') return { kind: 'saved' };
      const response = await fetch(`/api/board/${digest}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': board.etag },
        body: boardDocument(edit.notes),
      });
      if (response.ok) return { kind: 'saved' };
      if (response.status !== 412) return { kind: 'unavailable' };
    }
  } catch {
    // A missing acknowledgement is not a successful save. A retry re-reads
    // the current value and never blindly replaces the board.
  }
  return { kind: 'unavailable' };
}

export type LegacyNote = { source: 'Older browser storage' | 'Older local server storage' | 'Browser copy of this package'; note: BoardNote };

export async function readLegacyBoard(digest: string, server: boolean): Promise<{ rows: LegacyNote[]; partial: boolean }> {
  const rows: LegacyNote[] = [];
  let partial = false;
  try {
    rows.push(...parseBoard(localStorage.getItem('pt-board-v1') ?? '').map(note =>
      ({ source: 'Older browser storage' as const, note })));
    if (server) rows.push(...loadLocalBoard(digest).map(note => ({ source: 'Browser copy of this package' as const, note })));
  } catch {
    partial = true;
  }
  if (server) {
    try {
      const response = await fetch(`/api/board/${digest}/legacy`, { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('Legacy board unavailable');
      rows.push(...parseBoard(await response.text()).map(note => ({ source: 'Older local server storage' as const, note })));
    } catch {
      partial = true;
    }
  }
  return { rows, partial };
}
