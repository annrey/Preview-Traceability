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

const STORAGE_KEY = 'pt-board-v1';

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

function noteKey(note: Pick<BoardNote, 'snapshotId' | 'objectId'>): string {
  return `${note.snapshotId}\n${note.objectId}`;
}

export function mergeBoardNotes(local: readonly BoardNote[], server: readonly BoardNote[]): BoardNote[] {
  const merged = new Map<string, BoardNote>();
  for (const note of server) merged.set(noteKey(note), { ...note });
  for (const note of local) {
    const existing = merged.get(noteKey(note));
    if (!existing) {
      merged.set(noteKey(note), { ...note });
      continue;
    }
    const localText = note.text.trim();
    const serverText = existing.text.trim();
    const text = localText || serverText;
    const status: NoteStatus = note.status === 'handled' || existing.status === 'handled' ? 'handled' : 'open';
    merged.set(noteKey(note), { snapshotId: note.snapshotId, objectId: note.objectId, text, status });
  }
  return [...merged.values()].sort((a, b) => noteKey(a).localeCompare(noteKey(b)));
}

export function parseBoard(raw: string): BoardNote[] {
  try {
    const parsed = JSON.parse(raw) as { notes?: unknown };
    if (!Array.isArray(parsed.notes)) return [];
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

export function loadLocalBoard(): BoardNote[] {
  try {
    return parseBoard(localStorage.getItem(STORAGE_KEY) ?? '');
  } catch {
    return [];
  }
}

export function saveLocalBoard(notes: readonly BoardNote[]) {
  localStorage.setItem(STORAGE_KEY, boardDocument(notes));
}

export async function loadServerBoard(): Promise<BoardNote[] | null> {
  try {
    const response = await fetch('/api/board', { headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    return parseBoard(await response.text());
  } catch {
    return null;
  }
}

export async function saveServerBoard(notes: readonly BoardNote[]): Promise<boolean> {
  try {
    const response = await fetch('/api/board', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: boardDocument(notes),
    });
    return response.ok;
  } catch {
    return false;
  }
}
