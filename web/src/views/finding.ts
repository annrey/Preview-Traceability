import { receiptForRun, type RunReceipt } from '../assembly';
import { type FindingAnchor, type FindingInput, createFinding, serializeFinding } from '../finding';
import { listFindings, loadFinding, saveFinding, type LaterReproduction, type SavedFinding } from '../finding-store';
import { nodeCaption } from '../graph';
import { bundleSha256Hex } from '../finding';
import { inspectCard, loadCard, matchingCards, parseCard, saveCard, serializeCard, MAX_CARD_BYTES, type PortableCard } from '../qa-portable';
import { browserCardStorage } from '../qa-card-storage';
import { comparePortableMarkup } from './compare-panel';
import { appendEvent, queueState, readEvents, type QaEvent } from '../qa-events';
import { esc } from '../inspector';
import { type Bundle, state } from '../state';
import { formatCameraPose, viewpointQuery } from '../viewpoint';
import { canvasNotes, currentRun, findingEditor, setInspectorTab, ui } from '../shell';
import { paintFindingNotes, previewNotesText } from './reading-panel';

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
  const portableReview = state.previewMode === 'portable-review';
  const run = currentRun();
  const draftKey = JSON.stringify([snapshotId, node.id]);
  const noteText = canvasNotes.get(snapshotId)?.get(node.id) ?? '';
  const camera = state.mode === 'context'
    ? state.activeCamPreset
    : state.mode === 'space' && ui.spaceHandle
      ? formatCameraPose(ui.spaceHandle.pose())
      : '';
  const renderKey = JSON.stringify([draftKey, run?.id, state.mode, noteText, camera, state.activeCamPreset]);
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
    ${portableReview ? '<p class="muted">Reviewing the original from this QA card. Return to the prior workbench to mark or save new findings.</p>' : `<p class="viewpoint-link"><label>Viewpoint <input readonly value="${esc(`${location.origin}${location.pathname}?${viewpointQuery(snapshotId, node.id, state.mode, noteText, camera)}`)}" aria-label="Viewpoint link"></label></p>`}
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
        <button type="button" name="save-workbench" ${portableReview ? 'disabled' : ''}>Save to workbench</button>
        <button type="button" name="collect-notes" ${portableReview ? 'disabled' : ''}>Add preview notes to actual</button>
      </div>
      <section class="portable-reader" aria-label="Open portable QA card">
        <h4>Open portable QA card</h4><label>Import card JSON <input type="file" class="reader-file" accept="application/json,.json"></label>
        <label>Card ID <input class="reader-id" maxlength="64"></label><button type="button" class="reader-open">Open by ID</button>
        <button type="button" class="reader-restore" disabled>Open original context (review only)</button><button type="button" class="reader-export" disabled>Download card JSON (includes both complete bundles)</button><div class="reader-result" role="status"></div>
      </section>
      <section id="finding-notes"></section>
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
  const collectNotes = form.elements.namedItem('collect-notes') as HTMLButtonElement;
  collectNotes.onclick = () => {
    const block = previewNotesText(snapshotId);
    if (!block) {
      status.textContent = 'There are no preview notes to add.';
      return;
    }
    const actual = form.elements.namedItem('actual') as HTMLTextAreaElement;
    if (!actual.value.includes(block)) {
      actual.value = actual.value.trim() ? `${actual.value.trim()}\n${block}` : block;
      draft.input.actual = actual.value;
    }
    status.textContent = 'Preview notes were added to the actual result. They stay on the preview.';
  };
  paintFindingNotes();
  const savedSection = findingEditor.querySelector<HTMLElement>('.saved-findings')!;
  const reader = findingEditor.querySelector<HTMLElement>('.portable-reader')!;
  const readerFile = reader.querySelector<HTMLInputElement>('.reader-file')!;
  const readerId = reader.querySelector<HTMLInputElement>('.reader-id')!;
  const readerResult = reader.querySelector<HTMLElement>('.reader-result')!;
  const readerExport = reader.querySelector<HTMLButtonElement>('.reader-export')!;
  const readerRestore = reader.querySelector<HTMLButtonElement>('.reader-restore')!;
  let readerCard: PortableCard | undefined;
  const displayReader = async (card: PortableCard, id: string) => {
    const checked = await inspectCard(card);
    readerCard = card; readerId.value = id; readerExport.disabled = false; readerRestore.disabled = false;
    const before = checked.original.bundle.versions.find(v => v.id === card.original.snapshotId)!;
    const after = checked.candidate.bundle.versions.find(v => v.id === card.candidate.snapshotId);
    readerResult.innerHTML = `<p>Card <code>${esc(id)}</code> · finding <code>${esc(card.findingId)}</code></p>
      <p>Original ${esc(card.original.bundleDigest)} / ${esc(card.original.snapshotId)} / ${esc(card.original.objectId)}</p>
      <p>Candidate ${esc(card.candidate.bundleDigest)} / ${esc(card.candidate.snapshotId)} / ${esc(card.candidate.objectId)} · ${esc(checked.candidate.status)}</p>
      <p>Receipt ${esc(card.receipt.id)} · ${esc(card.receipt.outcome)} · ${esc(card.receipt.source)} · ${esc(card.receipt.scope)} · evidence ${esc(card.receipt.evidence || 'not supplied')}</p>
      ${comparePortableMarkup(before, card.original.objectId, after, card.candidate.objectId)}<p class="muted">Digests identify bytes, not execution. The receipt is supplied evidence.</p>`;
  };
  const readerFail = (error: unknown) => { readerCard = undefined; readerExport.disabled = true; readerRestore.disabled = true; readerResult.textContent = `Card unavailable: ${String(error)}`; };
  readerFile.onchange = async () => { try {
    const file = readerFile.files?.[0];
    if (!file || file.size > MAX_CARD_BYTES) throw new Error('Choose a file within the size limit.');
    const json = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(await file.arrayBuffer());
    const card = await parseCard(json), id = await saveCard(browserCardStorage, card);
    await displayReader(await loadCard(browserCardStorage, id), id);
  } catch (error) { readerFail(error); } };
  reader.querySelector<HTMLButtonElement>('.reader-open')!.onclick = async () => { try {
    const id = readerId.value.trim(); await displayReader(await loadCard(browserCardStorage, id), id);
  } catch (error) { readerFail(error); } };
  readerRestore.onclick = () => {
    if (!readerCard) return;
    const dirty = [...drafts.values()].some(draft => findingFields.some(field => draft.input[field].trim()));
    if (dirty && !window.confirm('Opening review-only context reloads the page and discards unsaved finding drafts. Continue?')) return;
    const url = new URL(window.location.href); url.searchParams.set('qa', readerId.value); window.location.assign(url);
  };
  if (state.previewMode === 'portable-review') {
    const returnButton = document.createElement('button'); returnButton.type = 'button'; returnButton.textContent = 'Return to prior workbench';
    returnButton.onclick = () => { const url = new URL(window.location.href); url.searchParams.delete('qa'); window.location.assign(url); };
    reader.prepend(returnButton);
    const id = new URLSearchParams(window.location.search).get('qa');
    if (id) void loadCard(browserCardStorage, id).then(card => displayReader(card, id)).catch(readerFail);
  }
  readerExport.onclick = () => { if (!readerCard) return; const url = URL.createObjectURL(new Blob([serializeCard(readerCard)], {type:'application/json'}));
    const a = document.createElement('a'); a.href = url; a.download = `qa-card-${readerId.value}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const renderSaved = async () => {
    try {
      const items = await listFindings();
      const filter = state.previewMode === 'archived-finding' || ui.pendingMarkedAnchor ? 'all' : (localStorage.getItem('preview-qa-filter') ?? 'all');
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
              <section class="qa-portable" aria-label="Portable QA card"></section>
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
            const portable = detail?.querySelector<HTMLElement>('.qa-portable');
            if (portable) {
              portable.innerHTML = `<h4>Portable comparison and receipt</h4>
                <p class="muted">Both exact bundles and the finding are included in the exported file. Share only approved material.</p>
                <label>Candidate bundle JSON <input type="file" class="portable-candidate" accept="application/json,.json"></label>
                <label>Candidate snapshot ID <input class="portable-snapshot" maxlength="128"></label>
                <label>Explicit candidate object ID <input class="portable-object" maxlength="128"></label>
                <label>Outcome <select class="portable-outcome"><option>not-run</option><option>blocked</option><option>pass</option><option>fail</option></select></label>
                <label>Test source <select class="portable-source"><option>later-retest</option><option>fixture-simulation</option><option>original-observation</option></select></label>
                <label>Scope <input class="portable-scope" maxlength="2000"></label>
                <label>Evidence pointer <input class="portable-evidence" maxlength="2000"></label>
                <button type="button" class="portable-create">Create and read back card</button>
                <label>Import portable card <input type="file" class="portable-import" accept="application/json,.json"></label>
                <label>Card ID <input class="portable-id" maxlength="64"></label><button type="button" class="portable-open">Open by ID</button>
                <button type="button" class="portable-export" disabled>Download card JSON (includes both complete bundles)</button><div class="portable-result" role="status"></div>`;
              const field = (selector: string) => portable.querySelector<HTMLInputElement>(selector)!;
              const result = portable.querySelector<HTMLElement>('.portable-result')!;
              const exportButton = portable.querySelector<HTMLButtonElement>('.portable-export')!;
              let current: PortableCard | undefined;
              const display = async (card: PortableCard, id: string) => {
                const checked = await inspectCard(card);
                current = card; field('.portable-id').value = id; exportButton.disabled = false;
                const before = checked.original.bundle.versions.find(v => v.id === card.original.snapshotId)!;
                const after = checked.candidate.bundle.versions.find(v => v.id === card.candidate.snapshotId);
                result.innerHTML = `<p>Card <code>${esc(id)}</code></p><p>Original ${esc(card.original.bundleDigest)} / ${esc(card.original.snapshotId)} / ${esc(card.original.objectId)}</p>
                  <p>Candidate ${esc(card.candidate.bundleDigest)} / ${esc(card.candidate.snapshotId)} / ${esc(card.candidate.objectId)} · ${esc(checked.candidate.status)}</p>
                  <p>Receipt <code>${esc(card.receipt.id)}</code> · ${esc(card.receipt.outcome)} · ${esc(card.receipt.source)} · scope ${esc(card.receipt.scope)} · evidence ${esc(card.receipt.evidence || 'not supplied')}</p>
                  ${comparePortableMarkup(before, card.original.objectId, after, card.candidate.objectId)}<p class="muted">Digests prove identity, not runtime. Receipt is supplied evidence; no automatic closure.</p>`;
              };
              const fail = (error: unknown) => { current = undefined; exportButton.disabled = true; result.textContent = `Card unavailable: ${String(error)}`; };
              // Associate only exact original identity; never infer from snapshot or label.
              void matchingCards(browserCardStorage, findingId, bundleDigest).then(async ids => {
                if (ids.length === 1) await display(await loadCard(browserCardStorage, ids[0]), ids[0]);
                else if (ids.length > 1) {
                  result.innerHTML = `<p>Multiple matching cards; choose an ID:</p>${ids.map(id => `<button type="button" class="matching-card" data-card-id="${esc(id)}">${esc(id)}</button>`).join('')}`;
                  result.querySelectorAll<HTMLButtonElement>('.matching-card').forEach(button => button.onclick = () => { const id = button.dataset.cardId!; void loadCard(browserCardStorage, id).then(card => display(card, id)).catch(fail); });
                } else result.textContent = 'No matching portable card for this finding and original digest.';
              }).catch(fail);
              const fileText = async (file: File | undefined) => {
                if (!file || file.size > MAX_CARD_BYTES) throw new Error('Choose a file within the size limit.');
                return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
              };
              portable.querySelector<HTMLButtonElement>('.portable-create')!.onclick = async () => {
                try {
                  if (saved.bundleVerification !== 'verified' || !saved.submittedJson || !saved.meta.originalBundleAvailable) throw new Error('Exact original finding and bundle are unavailable.');
                  const response = await fetch(`/api/findings/${findingId}/bundle`);
                  if (!response.ok) throw new Error('Original archive unavailable.');
                  const originalJson = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
                  const candidateJson = await fileText(field('.portable-candidate').files?.[0]);
                  const candidateDigest = await bundleSha256Hex(new TextEncoder().encode(candidateJson));
                  const originalAnchor = saved.finding.anchor as { snapshotId: string; objectId: string };
                  const card: PortableCard = { schemaVersion: 1, findingId, findingJson: saved.submittedJson,
                    original: { bundleDigest, bundleJson: originalJson, snapshotId: originalAnchor.snapshotId, objectId: originalAnchor.objectId },
                    candidate: { bundleDigest: candidateDigest, bundleJson: candidateJson, snapshotId: field('.portable-snapshot').value, objectId: field('.portable-object').value },
                    receipt: { id: crypto.randomUUID(), outcome: field('.portable-outcome').value as PortableCard['receipt']['outcome'], source: field('.portable-source').value as PortableCard['receipt']['source'], scope: field('.portable-scope').value, evidence: field('.portable-evidence').value } };
                  const id = await saveCard(browserCardStorage, card); await display(await loadCard(browserCardStorage, id), id);
                } catch (error) { fail(error); }
              };
              field('.portable-import').onchange = async () => { try {
                const card = await parseCard(await fileText(field('.portable-import').files?.[0]));
                const id = await saveCard(browserCardStorage, card); await display(await loadCard(browserCardStorage, id), id);
              } catch (error) { fail(error); } };
              portable.querySelector<HTMLButtonElement>('.portable-open')!.onclick = async () => { try {
                const id = field('.portable-id').value.trim(), card = await loadCard(browserCardStorage, id);
                await display(card, id);
              } catch (error) { fail(error); } };
              exportButton.onclick = () => { if (!current) return; const url = URL.createObjectURL(new Blob([serializeCard(current)], {type:'application/json'}));
                const a = document.createElement('a'); a.href = url; a.download = `qa-card-${field('.portable-id').value}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
            }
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
      const marked = ui.pendingMarkedAnchor;
      if (marked) {
        ui.pendingMarkedAnchor = undefined;
        const matches = items.filter(item => !item.damaged && item.bundleDigest === marked.digest && item.snapshotId === marked.snapshotId && item.objectId === marked.objectId);
        if (matches.length === 1) savedSection.querySelector<HTMLButtonElement>(`.saved-finding-row[data-id="${matches[0].findingId}"]`)?.click();
        else {
          const message = document.createElement('p'); message.setAttribute('role', 'status');
          message.textContent = matches.length ? 'Multiple findings match this exact anchor. Choose a finding below.' : 'No stored finding matches this exact bundle and anchor.';
          savedSection.prepend(message);
        }
      }
      const requestedFinding = new URLSearchParams(window.location.search).get('finding');
      if (state.previewMode === 'archived-finding' && requestedFinding) {
        savedSection.querySelector<HTMLButtonElement>(`.saved-finding-row[data-id="${requestedFinding}"]`)?.click();
      }
    } catch {
      savedSection.innerHTML = '<p class="muted">The workbench store is unreachable — findings cannot be saved or reloaded right now.</p>';
    }
  };
  if (!portableReview) void renderSaved();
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
