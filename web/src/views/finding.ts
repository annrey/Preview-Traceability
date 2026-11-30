import { receiptForRun, type RunReceipt } from '../assembly';
import { type FindingAnchor, type FindingInput, createFinding, serializeFinding } from '../finding';
import { listFindings, loadFinding, saveFinding, type LaterReproduction, type SavedFinding } from '../finding-store';
import { nodeCaption } from '../graph';
import { appendEvent, queueState, readEvents, type QaEvent } from '../qa-events';
import { esc } from '../inspector';
import { type Bundle, state } from '../state';
import { currentRun, findingEditor, setInspectorTab, ui } from '../shell';

export const findingFields = ['title', 'reproduction', 'expected', 'actual'] as const;
export type FindingDraft = { input: FindingInput; runId?: string; candidateId?: string; receipt?: RunReceipt };
export const findingDrafts = new WeakMap<Bundle, Map<string, FindingDraft>>();

const receiptCells = (cells: unknown) => Array.isArray(cells)
  ? cells.map(cell => Array.isArray(cell) ? `[${cell[0]}, ${cell[1]}]` : '').join(', ')
  : '';

function runtimeEvidenceHtml(saved: SavedFinding): string {
  const runtime = saved.runtimeEvidence;
  const receipt = saved.finding.runReceipt as RunReceipt | undefined;
  const observations = receipt?.observations.map(observation => {
    const result = observation.result === 'overlap'
      ? `overlap at ${receiptCells(observation.overlaps)}`
      : observation.result === 'placed'
        ? 'placed'
        : 'no edge contact';
    return `<li>Candidate ${esc(observation.candidate.id)}: ${esc(result)} <code>${esc(receiptCells(observation.candidate.cells))}</code></li>`;
  }).join('') ?? '';
  return `<section class="runtime-evidence-panel">
    <h4>Authoring receipt</h4>
    <p><strong>${esc(runtime?.status ?? 'unavailable')}</strong>${runtime?.runId ? ` · run <code>${esc(runtime.runId)}</code>` : ''}${saved.bundleVerification ? ` · bundle ${esc(saved.bundleVerification)}` : ''}</p>
    ${receipt ? `<ol>${observations}</ol><p>Installed: <code>${esc(receipt.installed ? `${receipt.installed.id} ${receiptCells(receipt.installed.cells)}` : 'none')}</code>; occupied: <code>${esc(receiptCells(receipt.occupied))}</code></p>` : ''}
    ${runtime?.conflicts?.length ? `<p class="warning">Conflicts: ${runtime.conflicts.map(conflict => `<code>${esc(conflict)}</code>`).join(' ')}</p>` : ''}
    ${runtime?.limits ? `<p class="muted">${esc(runtime.limits)}</p>` : ''}
  </section>`;
}

function laterReproductionHtml(later: LaterReproduction | undefined): string {
  return `<p><strong>${esc(later?.status ?? 'notSupplied')}</strong>${later?.runId ? ` · run <code>${esc(later.runId)}</code>` : ''}${later?.reason ? ` — ${esc(later.reason)}` : ''}</p>`;
}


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
  const labels = ['Title', 'Steps to reproduce', 'Expected result', 'Actual result'];
  findingEditor.innerHTML = `<div class="finding-card">
    <p class="finding-anchor"><strong>${esc(nodeCaption(node))}</strong><code>${esc(snapshotId)} / ${esc(node.id)}</code></p>
    <p class="muted">Drafts stay in this page until reload. Nothing is uploaded.</p>
    ${state.previewMode === 'archived-finding' ? '<p class="muted">Viewing byte-verified archived original bundle bytes for a saved finding. This is a readback view, not a replay of the original run.</p>' : ''}
    ${state.bundleSha256 ? '' : '<p class="finding-unbound warning">The bundle digest is unavailable, so this finding cannot be bound to the exact bundle bytes. A reviewer will not be able to verify it was logged against this bundle.</p>'}
    <form>
      ${findingFields.map((key, i) => `<label>${labels[i]}
        ${key === 'title' ? `<input name="${key}" required>` : `<textarea name="${key}" rows="2" required></textarea>`}
      </label>`).join('')}
      ${run || draft.receipt ? `<label>Original runtime reference <select name="run"><option value="">None</option>${draft.receipt ? `<option value="${esc(draft.receipt.runId)}">${esc(draft.receipt.runId)} (frozen receipt)</option>` : ''}${run && run.id !== draft.receipt?.runId ? `<option value="${esc(run.id)}">${esc(run.id)} (current run)</option>` : ''}</select></label>
      <label>Candidate (optional) <select name="candidate"><option value="">None</option>${(draft.receipt?.observations ?? []).map(({ candidate }) => `<option value="${esc(candidate.id)}">Candidate ${esc(candidate.id)}</option>`).join('')}</select></label>
      <p class="muted runtime-reference-copy">${draft.receipt ? `Draft references frozen receipt ${esc(draft.receipt.runId)} captured at ${esc(draft.receipt.capturedAt)}. Runtime references do not create a development evidence link.` : 'Select a run to freeze its receipt into this draft. Runtime references do not create a development evidence link.'}</p>` : ''}
      <div class="finding-actions">
        <button type="submit">Download finding JSON</button>
        <button type="button" name="save-workbench">Save to workbench</button>
      </div>
      <section class="saved-findings" aria-label="Saved findings"></section>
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
  if (run || draft.receipt) {
    const runField = form.elements.namedItem('run') as HTMLSelectElement;
    const candidateField = form.elements.namedItem('candidate') as HTMLSelectElement;
    runField.value = draft.runId ?? '';
    candidateField.value = draft.candidateId ?? '';
    candidateField.disabled = !draft.receipt;
    const replaceRunOptions = () => {
      runField.innerHTML = `<option value="">None</option>${draft.receipt ? `<option value="${esc(draft.receipt.runId)}">${esc(draft.receipt.runId)} (frozen receipt)</option>` : ''}${run && run.id !== draft.receipt?.runId ? `<option value="${esc(run.id)}">${esc(run.id)} (current run)</option>` : ''}`;
      runField.value = draft.runId ?? '';
    };
    const replaceCandidates = () => {
      candidateField.innerHTML = `<option value="">None</option>${(draft.receipt?.observations ?? []).map(({ candidate }) => `<option value="${esc(candidate.id)}">Candidate ${esc(candidate.id)}</option>`).join('')}`;
      candidateField.value = draft.candidateId ?? '';
      candidateField.disabled = !draft.receipt;
    };
    runField.onchange = () => {
      const selected = runField.value;
      if (!selected) {
        delete draft.runId;
        delete draft.candidateId;
        delete draft.receipt;
      } else if (draft.receipt?.runId === selected) {
        draft.runId = selected;
      } else if (run?.id === selected) {
        draft.receipt = receiptForRun(run);
        draft.runId = selected;
        delete draft.candidateId;
      }
      replaceRunOptions();
      replaceCandidates();
      const copy = form.querySelector<HTMLElement>('.runtime-reference-copy');
      if (copy) {
        copy.textContent = draft.receipt
          ? `Draft references frozen receipt ${draft.receipt.runId} captured at ${draft.receipt.capturedAt}. Runtime references do not create a development evidence link.`
          : 'Select a run to freeze its receipt into this draft. Runtime references do not create a development evidence link.';
      }
      status.textContent = draft.receipt ? `Using frozen receipt ${draft.receipt.runId}.` : 'Runtime reference cleared.';
    };
    candidateField.onchange = () => {
      draft.candidateId = draft.receipt?.observations.some(o => o.candidate.id === candidateField.value) ? candidateField.value : undefined;
      status.textContent = '';
    };
  }
  const buildFindingJson = () => {
    for (const key of findingFields) {
      draft.input[key] = (form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement).value;
    }
    const anchor: FindingAnchor = { snapshotId, objectId: node.id };
    if (state.bundleSha256) anchor.bundleSha256 = state.bundleSha256;
    if (draft.receipt && draft.runId === draft.receipt.runId) {
      anchor.runId = draft.receipt.runId;
      if (draft.candidateId) anchor.candidateId = draft.candidateId;
    }
    return serializeFinding(createFinding(anchor, draft.input, draft.receipt && draft.runId === draft.receipt.runId ? draft.receipt : undefined));
  };
  form.onsubmit = event => {
    event.preventDefault();
    try {
      const findingJson = buildFindingJson();
      const blob = new Blob([findingJson], { type: 'application/json' });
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
  const saveButton = form.elements.namedItem('save-workbench') as HTMLButtonElement;
  const savedSection = findingEditor.querySelector<HTMLElement>('.saved-findings')!;
  const renderSaved = async () => {
    try {
      const items = await listFindings();
      const filter = state.previewMode === 'archived-finding' ? 'all' : (localStorage.getItem('preview-qa-filter') ?? 'all');
      const visible = items.filter(meta => {
        if (filter === 'all' || meta.damaged || !meta.bundleDigest) return true;
        try { return queueState(readEvents(localStorage, meta.findingId, meta.bundleDigest)) === filter; }
        catch { return true; } // Never hide damaged or mismatched evidence.
      });
      savedSection.innerHTML = items.length === 0
        ? '<p class="muted">No findings stored in this workbench yet.</p>'
        : `<label>QA queue <select class="qa-filter"><option value="all">All findings</option><option value="awaiting">Awaiting retest</option><option value="failed">Retest failed</option><option value="missing">Evidence missing</option></select></label><p class="muted">${visible.length} shown. Browser-local QA events are separate from the finding store.</p>` +
          visible.map(meta => meta.damaged
            ? `<div class="saved-finding-damaged"><strong>Stored finding cannot be read</strong><code>${esc(meta.findingId)}</code></div>`
            : `<button type="button" class="saved-finding-row" data-id="${esc(meta.findingId)}">
            <strong>${esc(meta.title ?? '(untitled)')}</strong>
            <code>${esc(meta.snapshotId)} / ${esc(meta.objectId)}</code>
          </button>`).join('');
      const filterControl = savedSection.querySelector<HTMLSelectElement>('.qa-filter');
      if (filterControl) { filterControl.value = filter; filterControl.onchange = () => { localStorage.setItem('preview-qa-filter', filterControl.value); void renderSaved(); }; }
      savedSection.querySelectorAll<HTMLButtonElement>('.saved-finding-row').forEach(row => {
        row.onclick = async () => {
          try {
            const saved = await loadFinding(row.dataset.id!);
            const claims = saved.finding as Record<string, unknown>;
            const anchor = saved.finding.anchor as { bundleSha256?: unknown } | undefined;
            const exportBound = typeof anchor?.bundleSha256 === 'string' && /^[0-9a-f]{64}$/.test(anchor.bundleSha256);
            row.insertAdjacentHTML('afterend', `<div class="saved-finding-detail">
              <p><strong>${esc(String(claims.title ?? ''))}</strong></p>
              <p class="muted">Finding ID <code>${esc(row.dataset.id!)}</code></p>
              <p class="muted">${esc(saved.meta.snapshotId)} / ${esc(saved.meta.objectId)} · bundle ${esc((saved.meta.bundleDigest ?? "").slice(0, 12))}… · original bundle ${saved.meta.originalBundleAvailable ? 'archived' : 'NOT available'}</p>
              <p><em>Reproduction:</em> ${esc(String(claims.reproduction ?? ''))}</p>
              <p><em>Expected:</em> ${esc(String(claims.expected ?? ''))}</p>
              <p><em>Actual:</em> ${esc(String(claims.actual ?? ''))}</p>
              <section class="qa-card" aria-label="QA field card"></section>
              ${runtimeEvidenceHtml(saved)}
              <section class="later-reproduction-panel"><h4>Later reproduction</h4>${laterReproductionHtml(saved.laterReproduction)}</section>
              <p><label>Compare stored reproduction ID <input class="reproduction-id-input" spellcheck="false" placeholder="64 hex characters"></label>
              <button type="button" class="compare-later-reproduction">Compare</button></p>
              <p class="muted">Recorded as supplied — persistence is not verification.</p>
              ${saved.meta.originalBundleAvailable && exportBound
                ? '<button type="button" class="open-original-finding">Open original object</button>'
                : `<p class="muted">${saved.meta.originalBundleAvailable ? 'This finding was not bound to exact bundle bytes when exported, so the archive is not a verified original.' : 'Original bundle unavailable — the exact object cannot be reopened.'}</p>`}
            </div>`);
            const detail = row.nextElementSibling;
            const qa = detail?.querySelector<HTMLElement>('.qa-card');
            const findingId = row.dataset.id!;
            const bundleDigest = saved.meta.bundleDigest ?? '';
            const showQa = () => {
              if (!qa) return;
              try {
                const events = readEvents(localStorage, findingId, bundleDigest);
                const sameArchive = state.previewMode === 'archived-finding' && state.bundleSha256 === bundleDigest
                  && new URLSearchParams(window.location.search).get('finding') === findingId;
                qa.innerHTML = `<h4>QA field card</h4><p>Queue: ${esc(queueState(events))}. Digest identifies bytes, not execution.</p>
                  <ol>${events.map(e => `<li>${esc(e.createdAt)} · ${esc(e.kind)} · candidate <code>${esc(e.candidateSnapshotId)}</code>${e.kind === 'retest' ? ` · ${esc(e.outcome)} · ${esc(e.source)} · ${esc(e.scope)} · evidence: ${esc(e.evidence || 'not supplied')}` : ''}</li>`).join('')}</ol>
                  ${sameArchive ? `<label>Candidate snapshot <select class="qa-candidate">${state.bundle.versions.map(v => `<option value="${esc(v.id)}">${esc(v.id)}</option>`).join('')}</select></label>
                    <button type="button" class="qa-link">Record candidate</button>
                    <label>Outcome <select class="qa-outcome"><option>not-run</option><option>blocked</option><option>pass</option><option>fail</option></select></label>
                    <label>Source <select class="qa-source"><option>later-retest</option><option>fixture-simulation</option><option>original-observation</option></select></label>
                    <label>Scope <input class="qa-scope" maxlength="2000"></label><label>Evidence pointer (optional) <input class="qa-evidence" maxlength="2000"></label>
                    <button type="button" class="qa-retest">Record receipt</button><p class="muted">For comparison use Overview → Before / After. A receipt is supplied evidence, not an automatic QA pass or closure.</p>`
                    : '<p>Open the exact original object before recording a candidate or receipt.</p>'}<p class="qa-status" role="status"></p>`;
                const write = (kind: 'link' | 'retest') => {
                  try {
                    const candidateSnapshotId = qa.querySelector<HTMLSelectElement>('.qa-candidate')!.value;
                    const base = { schemaVersion: 1 as const, id: crypto.randomUUID(), findingId, bundleDigest, createdAt: new Date().toISOString(), candidateSnapshotId };
                    const event: QaEvent = kind === 'link' ? { ...base, kind } : { ...base, kind,
                      outcome: qa.querySelector<HTMLSelectElement>('.qa-outcome')!.value as 'not-run' | 'blocked' | 'pass' | 'fail',
                      source: qa.querySelector<HTMLSelectElement>('.qa-source')!.value as 'original-observation' | 'later-retest' | 'fixture-simulation',
                      scope: qa.querySelector<HTMLInputElement>('.qa-scope')!.value,
                      evidence: qa.querySelector<HTMLInputElement>('.qa-evidence')!.value };
                    if (kind === 'retest' && [...events].reverse().find(e => e.kind === 'link')?.candidateSnapshotId !== candidateSnapshotId) throw new Error('Record this candidate first.');
                    appendEvent(localStorage, event); showQa();
                  } catch (error) { qa.querySelector<HTMLElement>('.qa-status')!.textContent = String(error); }
                };
                qa.querySelector<HTMLButtonElement>('.qa-link')?.addEventListener('click', () => write('link'));
                qa.querySelector<HTMLButtonElement>('.qa-retest')?.addEventListener('click', () => write('retest'));
              } catch (error) { qa.textContent = `QA events unavailable: ${String(error)}`; }
            };
            showQa();
            detail?.querySelector<HTMLButtonElement>('.compare-later-reproduction')?.addEventListener('click', async () => {
              const input = detail.querySelector<HTMLInputElement>('.reproduction-id-input');
              const panel = detail.querySelector<HTMLElement>('.later-reproduction-panel');
              if (!input || !panel) return;
              panel.innerHTML = '<h4>Later reproduction</h4><p class="muted">Comparing…</p>';
              try {
                const compared = await loadFinding(row.dataset.id!, input.value.trim());
                panel.innerHTML = `<h4>Later reproduction</h4>${laterReproductionHtml(compared.laterReproduction)}`;
              } catch {
                panel.innerHTML = '<h4>Later reproduction</h4><p><strong>notComparable</strong> — the comparison could not be read</p>';
              }
            });
            detail?.querySelector<HTMLButtonElement>('.open-original-finding')?.addEventListener('click', () => {
              const dirty = [...drafts.values()].some(draft => findingFields.some(field => draft.input[field].trim()));
              if (dirty && !window.confirm('Opening the original object reloads this page and discards unsaved finding drafts. Continue?')) return;
              const url = new URL(window.location.href);
              url.searchParams.set('finding', row.dataset.id!);
              window.location.assign(url);
            });
            row.onclick = null;
          } catch (error) {
            status.textContent = error instanceof Error ? error.message : 'Could not reload the finding.';
          }
        };
      });
      const requestedFinding = new URLSearchParams(window.location.search).get('finding');
      if (state.previewMode === 'archived-finding' && requestedFinding) {
        savedSection.querySelector<HTMLButtonElement>(`.saved-finding-row[data-id="${requestedFinding}"]`)?.click();
      }
    } catch {
      savedSection.innerHTML = '<p class="muted">The workbench store is unreachable — findings cannot be saved or reloaded right now.</p>';
    }
  };
  void renderSaved();
  saveButton.onclick = async () => {
    status.textContent = '';
    let findingJson: string;
    try {
      findingJson = buildFindingJson();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not create the finding.';
      return;
    }
    saveButton.disabled = true;
    try {
      const outcome = await saveFinding(findingJson);
      if (outcome.kind === 'saved') {
        status.textContent = `Saved as ${outcome.findingId.slice(0, 12)}… ${outcome.scope}`;
        void renderSaved();
      } else if (outcome.kind === 'rejected') {
        status.textContent = `Rejected: ${outcome.error}`;
      } else {
        status.textContent = 'Save outcome uncertain and the finding is not in the store — check the server and retry; the same bytes produce the same ID.';
      }
    } finally {
      saveButton.disabled = false;
    }
  };
  setInspectorTab(state.inspectorTab);
}
