import { openLegacyNotes } from './legacy-notes';
import { decideCompareBase, type CompareBaseDecision } from '../compare';
import { nodeColor } from '../graph';
import { recordCountLabel } from '../graph-reading';
import { detailMarkup, detailView, esc, linksMarkup } from '../inspector';
import { state } from '../state';
import { detail, directLinksMount, inspectorHeader, inspectorTriggerLabel, nodeButton, pinned, toggleInspectorBtn } from '../shell';
import { chooseComparison } from './selection-actions';
import { compareMarkup } from './compare-panel';
import { taskListMarkup, scheduleSave, setNoteStatus } from '../board-live';
import { renderReading } from './reading-panel';

function comparisonApplies(decision: CompareBaseDecision): boolean {
  switch (decision.result) {
    case 'applies':
      return true;
    case 'clearedForDifferentObject':
    case 'inactive':
      return false;
    default: {
      const unexpected: never = decision;
      throw new Error(`Unexpected compare decision: ${JSON.stringify(unexpected)}`);
    }
  }
}

function paintRecordCount(count: number | null) {
  const el = document.querySelector('#count');
  if (!el) return;
  const label = recordCountLabel(count);
  el.textContent = count === null ? '–' : String(count);
  el.setAttribute('title', label);
  el.setAttribute('aria-label', label);
}

export function renderDetail() {
  const view = detailView(state.version, state.selected);
  if (!view) {
    inspectorTriggerLabel.textContent = 'Details';
    inspectorTriggerLabel.removeAttribute('title');
    toggleInspectorBtn.setAttribute('aria-label', 'Details');
    paintRecordCount(null);
    inspectorHeader.innerHTML = '<span class="eyebrow">No selection</span><h2>Select an object</h2>';
    detail.innerHTML = '<p class="muted">Select an element on the canvas to inspect its lineage.</p>';
    directLinksMount.innerHTML = '';
    renderReading();
    return;
  }

  paintRecordCount(view.records.length);
  inspectorTriggerLabel.textContent = view.caption;
  inspectorTriggerLabel.title = view.caption;
  const records = recordCountLabel(view.records.length);
  toggleInspectorBtn.setAttribute('aria-label', `Details for ${view.caption}, ${records}`);
  toggleInspectorBtn.title = `${view.caption} · ${records}`;
  inspectorHeader.innerHTML = `<span class="eyebrow"><i class="dot" style="background:${nodeColor(view.node)}"></i>${esc(view.node.kind)} · ${esc(state.version.label)}</span><h2>${esc(view.caption)}</h2><code>${esc(view.node.id)}</code>`;

  // Cross-revision comparison is display-only: it never moves the selection
  // or switches the snapshot. The base belongs to the object it was chosen
  // for. Another object, or a base that is no longer a different snapshot,
  // shows that object's own record.
  const others = state.bundle.versions.filter(v => v.id !== state.version.id);
  const decision = decideCompareBase({
    compareBase: state.compareBase,
    boundObjectId: state.compareBaseObjectId,
    selectedObjectId: state.selected,
    otherSnapshotIds: others.map(v => v.id),
  });
  state.compareBase = decision.compareBase;
  state.compareBaseObjectId = decision.boundObjectId;
  const showComparison = comparisonApplies(decision);
  const control = others.length ? `<div class="compare-control"><label>Compare ${esc(view.caption)} with <select id="compare-base" aria-label="Compare this object with a snapshot">
    <option value="">No comparison</option>
    ${others.map(v => `<option value="${esc(v.id)}" ${v.id === state.compareBase ? 'selected' : ''}>${esc(v.id)} · ${esc(v.label)}</option>`).join('')}
  </select></label></div>` : '';
  detail.innerHTML = control + (showComparison
    ? compareMarkup(state.bundle.versions, state.compareBase, state.version.id, state.selected)
    : detailMarkup(view, nodeButton, pinned)) + taskListMarkup();
  detail.querySelector<HTMLButtonElement>('#review-legacy-notes')?.addEventListener('click', () => { void openLegacyNotes(); });
  detail.querySelectorAll<HTMLInputElement>('[data-task]').forEach(box => {
    box.onchange = () => {
      setNoteStatus(state.version.id, box.dataset.task ?? '', box.checked ? 'handled' : 'open');
      scheduleSave(state.version.id, box.dataset.task ?? '');
    };
  });
  const compareBaseSelect = detail.querySelector<HTMLSelectElement>('#compare-base');
  if (compareBaseSelect) compareBaseSelect.onchange = () => chooseComparison(compareBaseSelect.value, compareBaseSelect);
  directLinksMount.innerHTML = linksMarkup(view, state.bundleWritable);
  directLinksMount.querySelectorAll<HTMLButtonElement>('.confirm-edge').forEach(button => {
    button.onclick = async () => {
      const snapshot = button.dataset.snapshot ?? '';
      const from = button.dataset.from ?? '';
      const to = button.dataset.to ?? '';
      const type = button.dataset.type ?? '';
      const label = `${from} ${type} ${to} in ${snapshot}`;
      if (!window.confirm(`Confirm this link in the served bundle file?\n${label}\nThe digest will change. Earlier findings stay bound to the bytes they were exported against.`)) return;
      button.disabled = true;
      try {
        const response = await fetch('/api/confirm-edge', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ snapshot, from, to, type }),
        });
        if (!response.ok) {
          const message = (await response.text()).trim();
          throw new Error(message || `HTTP ${response.status}`);
        }
        window.location.reload();
      } catch (error) {
        button.disabled = false;
        window.alert(error instanceof Error ? error.message : 'Could not confirm the link.');
      }
    };
  });
  renderReading();
}
