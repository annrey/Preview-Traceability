import { esc } from '../inspector';
import { objectReading } from '../reading';
import { state } from '../state';
import { scheduleSave } from '../board-live';
import { canvasPins, collectedNotes, notesFor, canvasNotes } from '../shell';
import { renderBottomDock } from './dock';

const strip = () => document.querySelector<HTMLElement>('#reading-strip');

export function renderReading() {
  const mount = strip();
  if (!mount) return;
  const lines = state.selected ? objectReading(state.version, state.selected) : [];
  const saved = state.selected ? canvasNotes.get(state.version.id)?.get(state.selected)?.trim() : '';
  const savedNote = saved
    ? `<p class="reading-note"><span>${esc(saved)}</span><small>Note, not a confirmed link</small></p>`
    : '';
  const note = state.viewpointNote
    ? `<p class="reading-missing">${esc(state.viewpointNote)}</p>`
    : '';
  if (!lines.length && !note && !savedNote) {
    mount.hidden = true;
    mount.innerHTML = '';
    return;
  }
  mount.hidden = false;
  mount.innerHTML = `${note}${savedNote}<p class="reading-kicker">Reading</p><ol>${lines.map(line => {
    const mark = line.basis === 'unverified'
      ? '<small>未验证</small>'
      : line.basis === 'declared'
        ? '<small>Declared</small>'
        : line.basis === 'receipt'
          ? '<small>Receipt recorded</small>'
          : '';
    return `<li class="${line.basis === 'confirmed' ? 'is-confirmed' : 'is-open'}"><span>${esc(line.text)}</span>${mark}</li>`;
  }).join('')}</ol>`;
}

export function paintFindingNotes() {
  const mount = document.querySelector<HTMLElement>('#finding-notes');
  if (!mount) return;
  const notes = collectedNotes(state.version.id);
  mount.innerHTML = `<h3>Notes on this preview</h3>${notes.length
    ? `<ul>${notes.map(note => `<li><code>${esc(note.objectId)}</code> ${esc(note.text.trim() || 'Empty note')}</li>`).join('')}</ul><p class="muted">A finding collects these notes. It does not confirm a link.</p>`
    : '<p class="muted">No notes yet. Mark an object on the preview to leave one there.</p>'}`;
}

export function paintCanvasNotes() {
  document.querySelectorAll('.canvas-note').forEach(note => note.remove());
  const notes = notesFor(state.version.id);
  for (const [id, text] of notes) {
    const host = document.querySelector<HTMLElement>(`#viewer [data-node="${cssEscape(id)}"]`);
    if (!(host instanceof HTMLElement)) continue;
    const note = document.createElement('div');
    note.className = 'canvas-note';
    const label = document.createElement('span');
    label.textContent = 'Note';
    const field = document.createElement('textarea');
    field.rows = 2;
    field.maxLength = 280;
    field.value = text;
    field.setAttribute('aria-label', `Note on ${id}`);
    field.addEventListener('input', () => {
      notes.set(id, field.value);
      paintFindingNotes();
      scheduleSave();
    });
    field.addEventListener('click', event => event.stopPropagation());
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', event => {
      event.stopPropagation();
      notes.delete(id);
      canvasPins.get(state.version.id)?.delete(id);
      scheduleSave();
      paintCanvasNotes();
      paintFindingNotes();
      renderBottomDock();
    });
    note.append(label, field, remove);
    host.insertAdjacentElement('afterend', note);
  }
}

export function previewNotesText(snapshotId: string): string {
  return collectedNotes(snapshotId)
    .filter(note => note.text.trim())
    .map(note => `${note.objectId}: ${note.text.trim()}`)
    .join('\n');
}

function cssEscape(value: string): string {
  return window.CSS?.escape ? window.CSS.escape(value) : value.replace(/"/g, '\\"');
}
