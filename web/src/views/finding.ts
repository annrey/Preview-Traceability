import { type FindingAnchor, type FindingInput, createFinding } from '../finding';
import { nodeCaption } from '../graph';
import { esc } from '../inspector';
import { type Bundle, state } from '../state';
import { currentRun, findingEditor, setInspectorTab, ui } from '../shell';

export const findingFields = ['title', 'reproduction', 'expected', 'actual'] as const;
export type FindingDraft = { input: FindingInput; runId?: string; candidateId?: string };
export const findingDrafts = new WeakMap<Bundle, Map<string, FindingDraft>>();

export function renderFinding() {
  const node = state.version.nodes.find(n => n.id === state.selected);
  if (!node) {
    findingEditor.innerHTML = '<p class="muted">Select an object to log a finding.</p>';
    ui.renderedFindingKey = '';
    setInspectorTab(state.inspectorTab);
    return;
  }
  const snapshotId = state.version.id;
  const run = currentRun();
  const draftKey = JSON.stringify([snapshotId, node.id]);
  const renderKey = JSON.stringify([draftKey, run?.id]);
  if (ui.renderedFindingKey === renderKey) {
    setInspectorTab(state.inspectorTab);
    return;
  }
  ui.renderedFindingKey = renderKey;
  let drafts = findingDrafts.get(state.bundle);
  if (!drafts) {
    drafts = new Map();
    findingDrafts.set(state.bundle, drafts);
  }
  const draft = drafts.get(draftKey) ?? { input: { title: '', reproduction: '', expected: '', actual: '' } };
  drafts.set(draftKey, draft);
  if (draft.runId !== run?.id) {
    delete draft.runId;
    delete draft.candidateId;
  }
  const labels = ['Title', 'Steps to reproduce', 'Expected result', 'Actual result'];
  findingEditor.innerHTML = `<div class="finding-card">
    <p class="finding-anchor"><strong>${esc(nodeCaption(node))}</strong><code>${esc(snapshotId)} / ${esc(node.id)}</code></p>
    <p class="muted">Drafts stay in this page until reload. Nothing is uploaded.</p>
    ${state.bundleSha256 ? '' : '<p class="finding-unbound warning">The bundle digest is unavailable, so this finding cannot be bound to the exact bundle bytes. A reviewer will not be able to verify it was logged against this bundle.</p>'}
    <form>
      ${findingFields.map((key, i) => `<label>${labels[i]}
        ${key === 'title' ? `<input name="${key}" required>` : `<textarea name="${key}" rows="2" required></textarea>`}
      </label>`).join('')}
      ${run ? `<label>Local runtime reference <select name="run"><option value="">None</option><option value="${esc(run.id)}">${esc(run.id)}</option></select></label>
      <label>Candidate (optional) <select name="candidate"><option value="">None</option>${run.observations.map(({ candidate }) => `<option value="${esc(candidate.id)}">Candidate ${esc(candidate.id)}</option>`).join('')}</select></label>
      <p class="muted">Runtime references do not create a development evidence link.</p>` : ''}
      <button type="submit">Download finding JSON</button>
      <p class="finding-status" role="status" aria-live="polite"></p>
    </form>
  </div>`;
  const form = findingEditor.querySelector('form')!;
  const status = form.querySelector<HTMLElement>('.finding-status')!;
  for (const key of findingFields) {
    const field = form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement;
    field.value = draft.input[key];
    field.oninput = () => {
      draft.input[key] = field.value;
      status.textContent = '';
    };
  }
  if (run) {
    const runField = form.elements.namedItem('run') as HTMLSelectElement;
    const candidateField = form.elements.namedItem('candidate') as HTMLSelectElement;
    runField.value = draft.runId ?? '';
    candidateField.value = draft.candidateId ?? '';
    candidateField.disabled = !draft.runId;
    runField.onchange = () => {
      draft.runId = runField.value === run.id ? run.id : undefined;
      candidateField.disabled = !draft.runId;
      if (!draft.runId) {
        draft.candidateId = undefined;
        candidateField.value = '';
      }
      status.textContent = '';
    };
    candidateField.onchange = () => {
      draft.candidateId = run.observations.some(o => o.candidate.id === candidateField.value) ? candidateField.value : undefined;
      status.textContent = '';
    };
  }
  form.onsubmit = event => {
    event.preventDefault();
    for (const key of findingFields) {
      draft.input[key] = (form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement).value;
    }
    const anchor: FindingAnchor = { snapshotId, objectId: node.id };
    if (state.bundleSha256) anchor.bundleSha256 = state.bundleSha256;
    if (run && draft.runId === run.id) {
      anchor.runId = run.id;
      if (draft.candidateId) anchor.candidateId = draft.candidateId;
    }
    try {
      const finding = createFinding(anchor, draft.input);
      const blob = new Blob([JSON.stringify(finding, null, 2) + '\n'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const download = document.createElement('a');
      download.href = url;
      download.download = `finding-${(snapshotId + '-' + node.id).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 90)}.json`;
      findingEditor.append(download);
      download.click();
      download.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = state.bundleSha256 ? 'Download requested. The draft is still in this page.' : 'Download requested without a bundle digest — the finding is not bound to this bundle.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not create the finding.';
    }
  };
  setInspectorTab(state.inspectorTab);
}
