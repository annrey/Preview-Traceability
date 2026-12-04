import { openReviewCards } from './views/review-card';
import './style.css';
import { compatibleBundleSchemaVersion } from './bundle-schema';
import { bundleSha256Hex } from './finding';
import { esc } from './inspector';
import { hideRecordedAnchor, showRecordedAnchor } from './anchor-tip';
import { type Bundle, type InspectorTab, type ViewMode, state } from './state';
import { chromeForMode, parseViewpoint, viewpointNoteText } from './viewpoint';
import { paintAssemblySurface } from './views/assembly-presentation';
import { renderBottomDock } from './views/dock';
import { pathQuery } from './views/paths';
import { canRunAssembly, detail, setInspectorOpen, setInspectorTab, setNodesDrawerOpen, setRuntimePopoverOpen, toggleNodesBtn, viewer } from './shell';
import { captureNotes, hydrateBoard, replaceNotes, scheduleSave } from './board-live';
import { adoptViewpointNote } from './board';
import { renderView } from './views/view';
import { renderDetail } from './views/detail';
import { paintCanvasNotes, paintFindingNotes, renderReading } from './views/reading-panel';

import { renderLayerTree } from './views/layers';

document.querySelector<HTMLButtonElement>('#open-review-cards')!.onclick = () => openReviewCards();

let anchorTipNode: HTMLElement | null = null;

document.addEventListener('mouseover', event => {
  const target = (event.target as Element | null)?.closest?.('[data-node]') as HTMLElement | null;
  if (!target || !state.bundle) {
    if (!target) {
      anchorTipNode = null;
      hideRecordedAnchor();
    }
    return;
  }
  if (target === anchorTipNode) return;
  const objectId = target.dataset.node ?? '';
  if (!state.version.nodes.some(item => item.id === objectId)) {
    anchorTipNode = null;
    hideRecordedAnchor();
    return;
  }
  anchorTipNode = target;
  showRecordedAnchor(objectId, event.clientX, event.clientY);
});

document.addEventListener('mousemove', event => {
  const el = document.querySelector<HTMLElement>('#anchor-tip');
  if (anchorTipNode && el && !el.hidden) showRecordedAnchor(anchorTipNode.dataset.node ?? '', event.clientX, event.clientY);
});

document.addEventListener('mouseout', event => {
  const from = (event.target as Element | null)?.closest?.('[data-node]');
  const to = (event.relatedTarget as Node | null) instanceof Element
    ? (event.relatedTarget as Element).closest('[data-node]')
    : null;
  if (from && from !== to) {
    anchorTipNode = null;
    hideRecordedAnchor();
  }
});

document.querySelector<HTMLButtonElement>('#close-inspector')!.onclick = () => setInspectorOpen(false);
toggleNodesBtn.onclick = () => setNodesDrawerOpen(!state.nodesDrawerOpen);
document.querySelector<HTMLButtonElement>('#close-nodes')!.onclick = () => setNodesDrawerOpen(false);
document.querySelector<HTMLInputElement>('#layer-find')!.oninput = () => renderLayerTree();

document.querySelectorAll<HTMLButtonElement>('[data-inspector-tab]').forEach(btn => {
  btn.onclick = () => setInspectorTab(btn.dataset.inspectorTab as InspectorTab);
});

window.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if ((state.mode === 'html' || state.mode === 'space') && state.canvasTool === 'mark') {
    state.canvasTool = 'select';
    renderBottomDock();
    if (canRunAssembly()) paintAssemblySurface();
    return;
  }
  if (state.runtimePopoverOpen) setRuntimePopoverOpen(false);
  else if (state.inspectorOpen) setInspectorOpen(false);
});

document.querySelectorAll<HTMLButtonElement>('[data-dimension]').forEach(button => {
  button.onclick = () => {
    const dimension = button.dataset.dimension === 'logic' ? 'logic' : 'space';
    state.dimension = dimension;
    state.boardMode = 'design';
    state.mode = dimension;
    void renderView();
  };
});

window.addEventListener('board-note-replaced', () => {
  paintCanvasNotes();
  paintFindingNotes();
  renderReading();
  renderDetail();
});

document.querySelectorAll<HTMLButtonElement>('[data-board]').forEach(button => {
  button.onclick = () => {
    const board = button.dataset.board;
    if (board === 'inspect') {
      state.boardMode = 'inspect';
      setInspectorOpen(true);
      setInspectorTab('overview');
      document.querySelectorAll('[data-board]').forEach(item => item.classList.toggle('active', (item as HTMLElement).dataset.board === 'inspect'));
      return;
    }
    state.boardMode = board === 'prototype' ? 'prototype' : 'design';
    state.mode = state.boardMode === 'prototype' ? 'html' : state.dimension;
    void renderView();
  };
});

document.querySelector<HTMLSelectElement>('#more-view')!.onchange = event => {
  const mode = (event.target as HTMLSelectElement).value;
  (event.target as HTMLSelectElement).value = '';
  if (mode !== 'context' && mode !== 'flow' && mode !== 'project') return;
  state.mode = mode;
  void renderView();
};

document.querySelector<HTMLSelectElement>('#version')!.onchange = e => {
  if (!state.bundle) return;
  state.pathResult = null; pathQuery.invalidate();
  state.version = state.bundle.versions.find(v => v.id === (e.target as HTMLSelectElement).value)!;
  if (!state.version.nodes.some(n => n.id === state.selected)) state.selected = state.version.nodes.find(n => n.kind === 'target')?.id || '';
  void renderView();
};

async function init() {
  try {
    const params = new URLSearchParams(window.location.search);
    const findingId = params.get('finding');
    let serverBoard = false;
    let text: string;
    let previewMode: string | null;
    let archivedAnchor: { snapshotId: string; objectId: string } | null = null;

    if (findingId) {
      if (!/^[0-9a-f]{64}$/.test(findingId)) {
        throw new Error('Finding links use a 64-character lowercase sha256 finding ID.');
      }
      const [metaResponse, bundleResponse] = await Promise.all([
        fetch(`/api/findings/${findingId}`, { headers: { Accept: 'application/json' } }),
        fetch(`/api/findings/${findingId}/bundle`, { headers: { Accept: 'application/json' } }),
      ]);
      if (!metaResponse.ok) throw new Error(`Stored finding unavailable (HTTP ${metaResponse.status}).`);
      if (!bundleResponse.ok) {
        const message = (await bundleResponse.text()).trim();
        throw new Error(message || `Archived original bundle unavailable (HTTP ${bundleResponse.status}).`);
      }
      const saved = await metaResponse.json();
      if (saved?.meta?.findingId !== findingId) throw new Error('Stored finding readback does not match the requested ID.');
      const expectedDigest = saved?.meta?.bundleDigest;
      if (typeof expectedDigest !== 'string' || !/^[0-9a-f]{64}$/.test(expectedDigest)) {
        throw new Error('Stored finding does not carry a valid original bundle digest.');
      }
      const exportDigest = saved?.finding?.anchor?.bundleSha256;
      if (typeof exportDigest !== 'string' || !/^[0-9a-f]{64}$/.test(exportDigest)) {
        throw new Error('Stored finding was not bound to exact bundle bytes when exported, so its archived bytes cannot be presented as the verified original.');
      }
      if (exportDigest !== expectedDigest) throw new Error('Stored finding digest does not match its archived bundle digest.');
      const bytes = await bundleResponse.arrayBuffer();
      text = new TextDecoder().decode(bytes);
      const actualDigest = await bundleSha256Hex(bytes);
      if (actualDigest !== expectedDigest) throw new Error('Archived original bundle bytes do not match their digest.');
      const snapshotId = saved?.finding?.anchor?.snapshotId;
      const objectId = saved?.finding?.anchor?.objectId;
      if (typeof snapshotId !== 'string' || typeof objectId !== 'string') {
        throw new Error('Stored finding does not carry a complete snapshot/object anchor.');
      }
      archivedAnchor = { snapshotId, objectId };
      state.bundleSha256 = expectedDigest;
      serverBoard = true;
      previewMode = 'archived-finding';
    } else {
      const response = await fetch('/api/bundle', { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      // The Rust server hashes the raw bundle bytes once and ships the
      // digest, so the exported finding binds to the exact file a
      // receiver validates against. Standalone Vite dev serves no
      // header; fall back to hashing in the browser there.
      const headerDigest = response.headers.get('X-Bundle-Sha256');
      serverBoard = headerDigest !== null;
      const bytes = await response.arrayBuffer();
      text = new TextDecoder().decode(bytes);
      state.bundleSha256 = headerDigest && /^[0-9a-f]{64}$/.test(headerDigest)
        ? headerDigest
        : await bundleSha256Hex(bytes).catch(() => undefined);
      state.bundleWritable = response.headers.get('X-Bundle-Writable') === 'true';
      previewMode = response.headers.get('X-Preview-Mode');
    }

    const loaded: Bundle = JSON.parse(text);
    if (!compatibleBundleSchemaVersion(loaded?.schemaVersion) || !Array.isArray(loaded.versions) || !loaded.versions.length) {
      throw new Error('Expected legacy schemaVersion 1 or compatible major-one semver with nonempty versions');
    }
    state.bundle = loaded;
    state.previewMode = previewMode;
    const anchoredVersion = archivedAnchor
      ? state.bundle.versions.find(v => v.id === archivedAnchor.snapshotId)
      : undefined;
    if (archivedAnchor && !anchoredVersion) {
      throw new Error(`Archived finding snapshot ${archivedAnchor.snapshotId} is not in its original bundle.`);
    }
    state.version = anchoredVersion ?? state.bundle.versions.find(v => v.id === 'v2') ?? state.bundle.versions[0];
    const viewpoint = archivedAnchor ? { status: 'absent-query' as const } : parseViewpoint(params, state.bundle.versions);
    if (viewpoint.status === 'applied') {
      const version = state.bundle.versions.find(v => v.id === viewpoint.snapshotId);
      if (version) state.version = version;
      state.selected = viewpoint.objectId;
      state.mode = viewpoint.mode;
      const chrome = chromeForMode(viewpoint.mode);
      if (chrome.dimension) state.dimension = chrome.dimension;
      state.boardMode = chrome.boardMode;
      state.activeCamPreset = viewpoint.camera.status === 'preset' ? viewpoint.camera.preset : 'hero';
      state.spacePose = viewpoint.camera.status === 'pose' ? viewpoint.camera.pose : null;
      state.sliceRoot = viewpoint.objectId;
      state.viewpointNote = viewpoint.note && !viewpointNoteText(viewpoint, state.bundleSha256)
        ? 'The carried note was not applied because its bundle identity is missing or does not match.'
        : '';
      state.holdEmptySelection = false;
    } else if (viewpoint.status === 'missing-object') {
      const version = state.bundle.versions.find(v => v.id === viewpoint.snapshotId);
      if (version) state.version = version;
      state.selected = '';
      state.holdEmptySelection = true;
      state.viewpointNote = `${viewpoint.objectId} is not in snapshot ${viewpoint.snapshotId}. It was not attached to a nearby object.`;
    } else if (viewpoint.status === 'missing-snapshot') {
      state.holdEmptySelection = true;
      state.selected = '';
      state.viewpointNote = `Snapshot ${viewpoint.snapshotId} is not in this bundle.`;
    }
    if (archivedAnchor) {
      if (!state.version.nodes.some(n => n.id === archivedAnchor.objectId)) {
        throw new Error(`Archived finding object ${archivedAnchor.objectId} is not in snapshot ${state.version.id}.`);
      }
      state.selected = archivedAnchor.objectId;
    }
    const select = document.querySelector<HTMLSelectElement>('#version')!;
    select.innerHTML = state.bundle.versions.map(v => `<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('');
    select.value = state.version.id;
    await hydrateBoard(serverBoard);
    const carried = viewpointNoteText(viewpoint, state.bundleSha256);
    if (viewpoint.status === 'applied' && carried) {
      const next = adoptViewpointNote(captureNotes(), viewpoint.snapshotId, viewpoint.objectId, carried);
      if (next.outcome === 'adopted') {
        replaceNotes(next.notes);
        await scheduleSave(viewpoint.snapshotId, viewpoint.objectId, true);
      }
    }
    await renderView();
    setNodesDrawerOpen(true);
    if (archivedAnchor) {
      setInspectorOpen(true);
      setInspectorTab('finding');
    }
  } catch (e) {
    viewer.innerHTML = `<div class="artboard-stage"><div class="artboard-card empty-card"><h2>Bundle could not be loaded</h2><p>${esc(String(e))}</p><p>Check the local bundle server and reload. No synthetic evidence has been substituted.</p></div></div>`;
    detail.textContent = 'No data loaded.';
  }
}

void init();
