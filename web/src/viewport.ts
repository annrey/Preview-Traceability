// Viewport math for the three-column logic map. A selection does not
// move the frame. Focus asks for a new frame. Back restores the one saved
// just before that focus. Expand changes which object the neighborhood is
// cut around, and does not change the frame.

export type Frame = { x: number; y: number; width: number; height: number };

export type SliceAction = 'select' | 'expand';

export function nextSliceRoot(current: string, selected: string, action: SliceAction): string {
  if (action === 'expand') return selected || current;
  return current || selected;
}

export function frameAround(center: { x: number; y: number }, span: { width: number; height: number }, full: Frame): Frame {
  const width = Math.min(full.width, Math.max(1, span.width));
  const height = Math.min(full.height, Math.max(1, span.height));
  const x = clamp(center.x - width / 2, full.x, full.x + full.width - width);
  const y = clamp(center.y - height / 2, full.y, full.y + full.height - height);
  return { x, y, width, height };
}

export function zoomFrame(frame: Frame, factor: number, origin: { x: number; y: number }, full: Frame): Frame {
  const nextFactor = clamp(factor, 0.25, 4);
  const width = clamp(frame.width / nextFactor, Math.min(80, full.width), full.width);
  const height = clamp(frame.height / nextFactor, Math.min(60, full.height), full.height);
  const rx = frame.width === 0 ? 0 : (origin.x - frame.x) / frame.width;
  const ry = frame.height === 0 ? 0 : (origin.y - frame.y) / frame.height;
  const x = clamp(origin.x - rx * width, full.x, full.x + full.width - width);
  const y = clamp(origin.y - ry * height, full.y, full.y + full.height - height);
  return { x, y, width, height };
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}
