import { claimLegacyNote, listLegacyNotes } from '../board-live';
import { state } from '../state';

export async function openLegacyNotes() {
  const dialog = document.querySelector<HTMLDialogElement>('#legacy-note-dialog')!;
  const heading = document.createElement('h2');
  heading.textContent = 'Recover an old note';
  heading.id = 'legacy-note-title';
  const form = document.createElement('form');
  form.method = 'dialog';
  const close = document.createElement('button');
  close.textContent = 'Close';
  form.append(close);
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = 'Looking for old notes…';
  const body = document.createElement('div');
  dialog.replaceChildren(heading, status, body, form);
  dialog.showModal();

  const digest = state.bundleSha256;
  const anchor = { snapshotId: state.version.id, objectId: state.selected };
  const node = state.version.nodes.find(node => node.id === anchor.objectId);
  const target = document.createElement('p');
  target.textContent = `Destination: ${state.version.label} / ${node?.label ?? anchor.objectId} (${anchor.snapshotId} / ${anchor.objectId})`;
  const fingerprint = document.createElement('code');
  fingerprint.textContent = digest ?? '';
  fingerprint.title = 'Exact destination package SHA-256';
  body.append(target, fingerprint);
  const rule = document.createElement('p');
  rule.textContent = 'Old IDs do not prove which package a note belongs to. Check the source and destination before copying. The old record stays untouched.';
  body.append(rule);
  if (!digest || !node) {
    status.textContent = 'Select an object in an identified package before recovering a note.';
    return;
  }

  const { rows, partial } = await listLegacyNotes();
  if (!dialog.open || !status.isConnected) return;
  status.textContent = rows.length
    ? (partial ? 'Some old storage could not be read.' : '')
    : (partial ? 'No old notes found in accessible storage. Some storage could not be read.' : 'No old notes found.');
  if (!rows.length) return;
  const label = document.createElement('label');
  label.textContent = 'Old note ';
  const select = document.createElement('select');
  select.append(new Option('Choose a note', ''));
  rows.forEach(({ source, note }, i) => {
    select.append(new Option(`${source} · ${note.snapshotId} / ${note.objectId} · ${note.text.slice(0, 60) || '(empty note)'}`, String(i)));
  });
  label.append(select);
  const preview = document.createElement('p');
  preview.className = 'legacy-note-preview';
  const copy = document.createElement('button');
  copy.textContent = 'Copy to selected object';
  copy.disabled = true;
  select.onchange = () => {
    const row = select.value === '' ? undefined : rows[Number(select.value)];
    preview.textContent = row ? `[${row.note.status}] ${row.note.text || '(empty note)'}` : '';
    copy.disabled = !row;
  };
  copy.onclick = async () => {
    const row = select.value === '' ? undefined : rows[Number(select.value)];
    if (!row) return;
    copy.disabled = true;
    select.disabled = true;
    const result = await claimLegacyNote(digest, anchor, row.note);
    if (result === 'saved') {
      status.textContent = 'Note copied. The original was kept.';
    } else if (result === 'occupied') {
      status.textContent = 'This object already has a note or draft. Nothing was replaced.';
      select.disabled = false;
    } else if (result === 'wrong-target') {
      status.textContent = 'The destination changed. Close and reopen recovery to confirm the new destination.';
    } else {
      // The normal draft panel owns incomplete saves and conflict resolution.
      dialog.close();
    }
  };
  body.append(label, preview, copy);
}
