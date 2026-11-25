import { hitTestHotspots, hotspotPercent, readCapture } from '../capture';
import { displayContextLabel, group, nodeCaption } from '../graph';
import { esc } from '../inspector';
import { state } from '../state';
import { viewer } from '../shell';
import { activateCanvas } from './assembly';

// One module-level registration tracks the single open picker. A per-picker
// window listener would retain its detached capture frame — image included —
// every time a view or snapshot switch abandons an open picker, and a picker
// hidden by collapsing the Space prototype would keep swallowing Escape.
type CapturePicker = { close: () => void; connected: () => boolean; visible: () => boolean };
let activeCapturePicker: CapturePicker | undefined;

window.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !activeCapturePicker) return;
  if (!activeCapturePicker.connected()) {
    activeCapturePicker = undefined;
    return;
  }
  if (!activeCapturePicker.visible()) return;
  e.stopPropagation();
  activeCapturePicker.close();
}, true);

export function renderCapture(mount: HTMLElement = viewer) {
  const capture = readCapture(state.version.capture, state.version.nodes);
  if (!capture) {
    mount.innerHTML = '<div class="artboard-stage"><div class="artboard-card empty-card">This capture is invalid. No image or hotspots are shown.</div></div>';
    return;
  }
  const nodes = new Map(state.version.nodes.map(node => [node.id, node]));
  const hotspots = capture.hotspots.map(box => ({ box, node: nodes.get(box.nodeId)! }));
  const contextual = hotspots.filter(({ node }) => displayContextLabel(node.contextLabel));
  mount.innerHTML = `<div class="artboard-stage">
    <div class="artboard-card capture-card">
      <p id="capture-status" class="capture-status" role="status">Captured frame · ${capture.hotspots.length ? 'Select a mapped region' : 'No mapped regions'}</p>
      <div id="capture-frame" style="aspect-ratio:${capture.width}/${capture.height}">
        <img id="capture-image" src="${capture.imageSrc}" alt="Stored screenshot of ${esc(state.version.label)}">
        ${hotspots.map(({ box, node }) => {
          const caption = esc(nodeCaption(node) + ' · ' + node.id);
          const { left, top, width, height } = hotspotPercent(box, capture);
          return `<button class="capture-hotspot canvas-pin-target" type="button" data-node="${esc(box.nodeId)}" data-capture-hit
            aria-label="${caption}" title="${caption}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%"></button>`;
        }).join('')}
      </div>
      ${contextual.length ? `<div id="capture-captions" role="group" aria-label="Mapped objects">
        <span>Mapped</span>
        ${contextual.map(({ node }) => `<button type="button" data-node="${esc(node.id)}"
          aria-label="${esc(nodeCaption(node) + ' · ' + node.id)}">${esc(nodeCaption(node))}</button>`).join('')}
      </div>` : ''}
    </div>
  </div>`;
  const image = mount.querySelector<HTMLImageElement>('#capture-image')!;
  const showImageError = () => {
    if (!image.isConnected) return;
    mount.querySelector<HTMLElement>('#capture-frame')!.hidden = true;
    const captions = mount.querySelector<HTMLElement>('#capture-captions');
    if (captions) captions.hidden = true;
    mount.querySelector('#capture-status')!.textContent = 'The stored screenshot could not be decoded. No hotspots are shown.';
  };
  image.onerror = showImageError;
  if (image.complete && image.naturalWidth === 0) showImageError();

  // Pointer hits are resolved geometrically against every mapped rectangle,
  // not by which button paints on top: a point shared by two regions must
  // offer both qualified candidates without changing the selection or
  // creating a mark before the reviewer chooses. Keyboard activation
  // (detail 0) targets the deliberately focused region, so it stays direct.
  const frame = mount.querySelector<HTMLElement>('#capture-frame')!;
  let picker: HTMLElement | undefined;
  const closePicker = () => {
    picker?.remove();
    picker = undefined;
    if (activeCapturePicker?.close === closePicker) activeCapturePicker = undefined;
  };
  const applyHit = (nodeId: string) => {
    closePicker();
    activateCanvas(nodeId);
  };
  const openPicker = (hits: { nodeId: string }[], x: number, y: number) => {
    closePicker();
    picker = document.createElement('div');
    picker.className = 'capture-ambiguity';
    picker.setAttribute('role', 'group');
    picker.setAttribute('aria-label', 'Shared region — choose a mapped object');
    picker.innerHTML = `<span class="capture-ambiguity-label">Shared region — choose one</span>` +
      hits.map(hit => {
        const node = nodes.get(hit.nodeId)!;
        const caption = esc(nodeCaption(node) + ' · ' + node.id);
        return `<button type="button" data-candidate="${esc(node.id)}" aria-label="${caption}"><strong>${esc(nodeCaption(node))}</strong><code>${esc(node.id)}</code></button>`;
      }).join('');
    picker.querySelectorAll<HTMLButtonElement>('[data-candidate]').forEach(button => {
      button.onclick = () => applyHit(button.dataset.candidate!);
    });
    frame.appendChild(picker);
    // The frame clips overflow, so measure the picker and clamp it inside:
    // a click near the bottom or right edge must not push candidates out of reach.
    const frameBox = frame.getBoundingClientRect();
    const box = picker.getBoundingClientRect();
    const maxLeft = Math.max(0, 100 * (1 - box.width / frameBox.width));
    const maxTop = Math.max(0, 100 * (1 - box.height / frameBox.height));
    picker.style.left = Math.min(100 * x / capture.width, maxLeft) + '%';
    picker.style.top = Math.min(100 * y / capture.height, maxTop) + '%';
    activeCapturePicker = {
      close: closePicker,
      connected: () => !!picker?.isConnected,
      visible: () => !!picker && picker.getClientRects().length > 0,
    };
    picker.querySelector<HTMLButtonElement>('[data-candidate]')?.focus();
  };
  frame.addEventListener('click', e => {
    if (!picker) return;
    const target = e.target as HTMLElement;
    if (!target.closest('.capture-hotspot') && !target.closest('.capture-ambiguity')) closePicker();
  });
  // Choosing a mapped caption is already an explicit decision; a stale picker
  // must not invite a contradictory second choice afterwards. Registered as a
  // listener so wire()'s onclick assignment cannot replace it.
  mount.querySelectorAll<HTMLButtonElement>('#capture-captions button[data-node]').forEach(button =>
    button.addEventListener('click', closePicker));
  mount.querySelectorAll<HTMLButtonElement>('.capture-hotspot').forEach(button => {
    button.onclick = e => {
      if (e.detail === 0) {
        applyHit(button.dataset.node!);
        return;
      }
      const rect = frame.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = (e.clientX - rect.left) / rect.width * capture.width;
      const y = (e.clientY - rect.top) / rect.height * capture.height;
      const hits = hitTestHotspots(x, y, capture.hotspots);
      if (hits.length <= 1) {
        applyHit(hits[0]?.nodeId ?? button.dataset.node!);
        return;
      }
      openPicker(hits, x, y);
    };
  });
}
