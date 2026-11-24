import { hotspotPercent, readCapture } from '../capture';
import { displayContextLabel, group, nodeCaption } from '../graph';
import { esc } from '../inspector';
import { state } from '../state';
import { viewer } from '../shell';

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
          return `<button class="capture-hotspot canvas-pin-target" type="button" data-node="${esc(box.nodeId)}"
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
}
