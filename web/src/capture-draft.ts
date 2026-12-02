import { readCapture, type Region } from './capture.ts';
import type { Bundle } from './state.ts';

export function captureRegion(
  first: { x: number; y: number },
  last: { x: number; y: number },
  frame: Pick<Region, 'width' | 'height'>,
): Region | undefined {
  const axis = (a: number, b: number, size: number) => [
    Math.max(0, Math.min(size, Math.floor(Math.min(a, b)))),
    Math.max(0, Math.min(size, Math.ceil(Math.max(a, b)))),
  ];
  if (![first.x, first.y, last.x, last.y].every(Number.isFinite) ||
      first.x === last.x || first.y === last.y) return;
  const [x, right] = axis(first.x, last.x, frame.width);
  const [y, bottom] = axis(first.y, last.y, frame.height);
  if (right <= x || bottom <= y) return;
  return { x, y, width: right - x, height: bottom - y };
}

// The first capture needs no scaffold JSON and does not touch the open review.
export function screenshotBundle(pngBase64: string): Bundle {
  if (pngBase64.length < 44 || pngBase64.length > 1_048_576) {
    throw new Error('Choose a PNG up to 768 KiB and 4,096 pixels per side.');
  }
  const header = Uint8Array.from(atob(pngBase64.slice(0, 44)), char => char.charCodeAt(0));
  const bytes = new DataView(header.buffer);
  const capture = { pngBase64, width: bytes.getUint32(16), height: bytes.getUint32(20), hotspots: [] };
  if (!readCapture(capture, [])) throw new Error('Choose a PNG up to 768 KiB and 4,096 pixels per side.');
  return {
    schemaVersion: '1.0.0',
    versions: [{ id: 'capture-v1', label: 'Local screenshot', nodes: [], edges: [], capture }],
  };
}

type Target = { existingId: string } | { label: string };

// A new export, not an edit to the active bundle. It declares a location in
// a screenshot; a new target deliberately has no code link or evidence.
export function draftCaptureBundle(bundle: Bundle, snapshotId: string, region: Region, target: Target): Bundle {
  const version = bundle.versions.find(version => version.id === snapshotId);
  const capture = version && readCapture(version.capture, version.nodes);
  if (!version || !capture) throw new Error('This snapshot has no valid captured frame.');
  const hotspotIds = new Set(capture.hotspots.map(item => item.nodeId));
  let nodes = version.nodes;
  let nodeId: string;
  if ('existingId' in target) {
    nodeId = target.existingId;
    if (hotspotIds.has(nodeId) || !nodes.some(node => node.id === nodeId && node.kind === 'target')) {
      throw new Error('Choose a target that does not already have a mapped region.');
    }
  } else {
    const label = target.label.trim();
    if (!label || Array.from(label).length > 100 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(label)) {
      throw new Error('Enter a single-line target label of up to 100 characters.');
    }
    const ids = new Set(nodes.map(node => node.id));
    let next = capture.hotspots.length + 1;
    while (ids.has('target:region-' + next)) next++;
    nodeId = 'target:region-' + next;
    nodes = [...nodes, { id: nodeId, label, kind: 'target' }];
  }
  const updated = { ...version.capture as object, hotspots: [...capture.hotspots, { nodeId, ...region }] };
  if (!readCapture(updated, nodes)) throw new Error('The region must fit inside the frame and the capture may have at most 1,000 regions.');
  return {
    ...bundle,
    versions: bundle.versions.map(item => item === version ? { ...version, nodes, capture: updated } : item),
  };
}
