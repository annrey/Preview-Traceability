import { captureRegion, draftCaptureBundle } from '../capture-draft';
import { hotspotPercent, type Region } from '../capture';
import { nodeCaption, type Node } from '../graph';
import { esc } from '../inspector';
import type { Bundle } from '../state';

export function captureDraftMarkup(targets: readonly Node[]) {
  return `<button type="button" class="capture-draw" aria-expanded="false">Map region</button>
    <form class="capture-draft" hidden>
      <p>Draw a rectangle on the screenshot, or enter its pixel bounds. Export a separate bundle; the current review stays unchanged.</p>
      <div class="capture-bounds">
        <label>X <input name="x" type="number" min="0" required></label><label>Y <input name="y" type="number" min="0" required></label>
        <label>Width <input name="width" type="number" min="1" required></label><label>Height <input name="height" type="number" min="1" required></label>
      </div>
      <label>Map to <select name="target"><option value="">New visual target (no code link)</option>${targets.map(node =>
        `<option value="${esc(node.id)}">${esc(nodeCaption(node))} · ${esc(node.id)}</option>`).join('')}</select></label>
      <label>New target name <input name="label" required maxlength="100"></label>
      <button type="submit">Export region draft</button>
      <p class="capture-draft-status" role="status"></p>
    </form>`;
}

export function wireCaptureDraft(
  mount: HTMLElement, frame: HTMLElement, size: Pick<Region, 'width' | 'height'>, bundle: Bundle, snapshotId: string,
  closePicker: () => void,
) {
  const toggle = mount.querySelector<HTMLButtonElement>('.capture-draw')!;
  const form = mount.querySelector<HTMLFormElement>('.capture-draft')!;
  const bounds = (['x', 'y', 'width', 'height'] as const).map(key =>
    [key, form.elements.namedItem(key) as HTMLInputElement] as const);
  const target = form.querySelector<HTMLSelectElement>('select[name="target"]')!;
  const name = form.querySelector<HTMLInputElement>('input[name="label"]')!;
  const status = form.querySelector<HTMLElement>('.capture-draft-status')!;
  const box = document.createElement('div');
  box.className = 'capture-draft-box';
  box.hidden = true;
  frame.append(box);
  let gesture: { pointerId: number; first: { x: number; y: number } } | undefined;

  const draw = (region?: Region) => {
    box.hidden = !region || form.hidden;
    if (!region) return;
    const percentages = hotspotPercent(region, size);
    for (const axis of ['left', 'top', 'width', 'height'] as const) box.style[axis] = percentages[axis] + '%';
  };
  const fromInputs = () => Object.fromEntries(bounds.map(([key, input]) => [key, input.valueAsNumber])) as Region;
  form.addEventListener('input', () => {
    const { x, y, width, height } = fromInputs();
    draw(x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= size.width && y + height <= size.height
      ? { x, y, width, height } : undefined);
  });
  toggle.onclick = () => {
    closePicker();
    form.hidden = !form.hidden;
    if (gesture) {
      const { pointerId } = gesture;
      gesture = undefined;
      if (frame.hasPointerCapture(pointerId)) frame.releasePointerCapture(pointerId);
    }
    toggle.setAttribute('aria-expanded', String(!form.hidden));
    toggle.textContent = form.hidden ? 'Map region' : 'Cancel mapping';
    frame.classList.toggle('capture-drawing', !form.hidden);
    frame.querySelectorAll<HTMLButtonElement>('.capture-hotspot').forEach(button => { button.disabled = !form.hidden; });
    if (form.hidden) {
      // Cancel the unsaved mapping; reopening starts with blank bounds and target.
      form.reset();
      name.disabled = false;
      status.textContent = '';
    }
    draw();
  };
  target.onchange = () => { name.disabled = !!target.value; };
  const point = (event: PointerEvent) => {
    const frameRect = frame.getBoundingClientRect();
    return { x: (event.clientX - frameRect.left) * size.width / frameRect.width,
      y: (event.clientY - frameRect.top) * size.height / frameRect.height };
  };
  frame.addEventListener('pointerdown', event => {
    if (form.hidden || event.button !== 0 || !event.isPrimary || gesture) return;
    event.preventDefault();
    gesture = { pointerId: event.pointerId, first: point(event) };
    frame.setPointerCapture(event.pointerId);
    draw();
  });
  frame.addEventListener('pointermove', event => {
    if (gesture && gesture.pointerId === event.pointerId) draw(captureRegion(gesture.first, point(event), size));
  });
  frame.addEventListener('pointerup', event => {
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const region = captureRegion(gesture.first, point(event), size);
    gesture = undefined;
    if (region) {
      for (const [key, input] of bounds) input.value = String(region[key]);
      draw(region);
    } else form.dispatchEvent(new Event('input'));
  });
  frame.addEventListener('lostpointercapture', event => {
    if (gesture?.pointerId !== event.pointerId) return;
    gesture = undefined;
    form.dispatchEvent(new Event('input'));
  });
  form.onsubmit = event => {
    event.preventDefault();
    try {
      const draft = draftCaptureBundle(bundle, snapshotId, fromInputs(),
        target.value ? { existingId: target.value } : { label: name.value });
      const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'capture-region-draft.bundle.json';
      form.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = 'Exported a separate review bundle. Open it to continue mapping; existing findings stay on the original bundle.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not export the region draft.';
    }
  };
}
