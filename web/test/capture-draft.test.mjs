import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureRegion, draftCaptureBundle, screenshotBundle } from '../src/capture-draft.ts';
import { readCapture } from '../src/capture.ts';

const source = JSON.parse(readFileSync(new URL('../../examples/captured-orders.bundle.json', import.meta.url)));
const original = source.versions[0];
const region = { x: 2, y: 3, width: 4, height: 5 };

test('drag uses image pixels, clamps out-of-frame pointers and rejects a zero-area gesture', () => {
  assert.deepEqual(captureRegion({ x: 10.2, y: 7.3 }, { x: -3, y: 4.9 }, { width: 10, height: 12 }),
    { x: 0, y: 4, width: 10, height: 4 });
  assert.equal(captureRegion({ x: 1, y: 2 }, { x: 1, y: 8 }, { width: 10, height: 12 }), undefined);
  assert.equal(captureRegion({ x: NaN, y: 2 }, { x: 3, y: 8 }, { width: 10, height: 12 }), undefined);
});

test('a local PNG can start a capture without scaffolding, with no evidence asserted', () => {
  const starter = screenshotBundle(original.capture.pngBase64);
  const snapshot = starter.versions[0];
  const next = draftCaptureBundle(starter, snapshot.id, region, { label: 'Status panel' }).versions[0];
  assert.deepEqual(snapshot.nodes, []);
  assert.deepEqual(snapshot.capture.hotspots, []);
  assert.deepEqual(next.nodes, [{ id: 'target:region-1', label: 'Status panel', kind: 'target' }]);
  assert.deepEqual(next.edges, []);
  assert.deepEqual(readCapture(next.capture, next.nodes).hotspots, [{ nodeId: 'target:region-1', ...region }]);
  assert.throws(() => screenshotBundle('A'.repeat(44)), /PNG/);
});

test('mapping existing objects preserves evidence and never overwrites an existing hotspot', () => {
  const bundle = structuredClone(source);
  bundle.versions[0].nodes.push({ id: 'target:new-panel', label: 'Panel', kind: 'target' });
  const draft = draftCaptureBundle(bundle, original.id, region, { existingId: 'target:new-panel' });
  assert.deepEqual(draft.versions[0].nodes, bundle.versions[0].nodes);
  assert.deepEqual(draft.versions[0].edges, bundle.versions[0].edges);
  assert.equal(bundle.versions[0].capture.hotspots.length, original.capture.hotspots.length);
  assert.throws(() => draftCaptureBundle(draft, original.id, region, { existingId: 'target:new-panel' }), /already/);
  assert.throws(() => draftCaptureBundle(bundle, original.id, { ...region, x: -1 }, { label: 'Panel' }), /inside/);
});
