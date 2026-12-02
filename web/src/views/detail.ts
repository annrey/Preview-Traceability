import { openLegacyNotes } from './legacy-notes';
import { decideCompareBase, type CompareBaseDecision } from '../compare';
import { nodeColor } from '../graph';
import { recordCountLabel } from '../graph-reading';
import { detailMarkup, detailView, esc, linksMarkup } from '../inspector';
import { state } from '../state';
import { activateCanvas } from './assembly';
import { renderFinding } from './finding';
import { renderLogicMap, renderRelationships } from './graph-view';
import { renderImpactControl } from './impact-panel';
import { pathQuery, renderPathPanel } from './paths';
import { bottomDock, currentGraph, detail, directLinksMount, inspectorHeader, inspectorTriggerLabel, linksPane, nodeButton, nodesDrawer, pinned, setInspectorOpen, toggleInspectorBtn, ui, viewer } from '../shell';
import { refreshSpaceCompare, spaceOptions, syncSpaceCompareChrome } from './space';
import { focusLogicSelection } from './graph-view';
import { compareMarkup } from './compare-panel';
import { taskListMarkup, scheduleSave, setNoteStatus } from '../board-live';
import { renderLayerTree } from './layers';
import { renderReading } from './reading-panel';

export function reflectSelection(el: HTMLElement) {
  const actionOnly = el.dataset.canvasAction !== undefined && state.canvasTool === 'use';
  const active = !actionOnly && el.dataset.node === state.selected;
  el.classList.toggle('selected', active);
  if (actionOnly) el.removeAttribute('aria-pressed');
  else el.setAttribute('aria-pressed', String(active));
}

export function choose(id: string, openDetails = false) {
  if (!state.version.nodes.some(node => node.id === id)) return;
  const changed = state.selected !== id;
  if (changed) { state.pathResult = null; pathQuery.invalidate(); }
  const source = document.activeElement?.closest('[data-node]');
  const fromLinks = !!source?.closest('#links-pane');
  const focusRegion = source?.closest('#viewer') ? viewer
    : source?.closest('#detail') ? detail
    : source?.closest('#nodes-drawer') ? nodesDrawer
    : undefined;
  const fromLayers = !!source?.closest('#targets');
  if (fromLayers) state.sliceRoot = id;
  state.selected = id;
  state.holdEmptySelection = false;
  renderDetail();
  renderImpactControl();
  renderFinding();
  if (openDetails) setInspectorOpen(true);
  if (changed && state.mode === 'logic') {
    renderLogicMap();
    if (fromLayers) focusLogicSelection();
  }
  if (changed && state.mode === 'context') {
    renderRelationships();
    ui.scene3D?.rebuild(currentGraph(), state.selected, fromLayers ? 'focus' : 'none');
  }
  if (changed && state.mode === 'space') {
    renderPathPanel();
    renderRelationships();
    if (fromLayers) {
      ui.spaceHandle?.update(spaceOptions());
      ui.spaceHandle?.flyTo(state.selected);
    } else ui.spaceHandle?.select(state.selected);
    syncSpaceCompareChrome();
  }
  document.querySelectorAll<HTMLElement>('[data-node]').forEach(reflectSelection);
  renderLayerTree();
  if (source && !source.isConnected && focusRegion) {
    Array.from(focusRegion.querySelectorAll<HTMLElement | SVGElement>('[data-node]')).find(el => el.dataset.node === id)?.focus();
  } else if (source && !source.isConnected && fromLinks) {
    if (state.inspectorTab === 'links' && !linksPane.hidden) linksPane.focus();
    else if (!detail.hidden) detail.focus();
  }
}

export function wire() {
  // Capture hotspots own their click handling: a pointer hit is resolved
  // geometrically against every overlapping region in capture-panel.
  document.querySelectorAll<HTMLElement>('[data-node]:not([data-canvas-action]):not([data-capture-hit])').forEach(el => {
    el.onclick = () => ((state.mode === 'html' || state.mode === 'space') && viewer.contains(el) ? activateCanvas(el.dataset.node) : choose(el.dataset.node!, true));
  });
}

export function inspectLogic() {
  document.querySelector<HTMLButtonElement>('[data-mode="logic"]')!.click();
  document.querySelector<HTMLSelectElement>('#graph-filter')?.focus();
}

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
  if (compareBaseSelect) compareBaseSelect.onchange = () => {
    state.compareBase = compareBaseSelect.value;
    state.compareBaseObjectId = state.selected;
    renderDetail();
    if (state.mode === 'space') refreshSpaceCompare();
    detail.querySelector<HTMLSelectElement>('#compare-base')?.focus();
  };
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
  wire();
  renderReading();
}
