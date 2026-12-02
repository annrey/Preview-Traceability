import assert from 'node:assert/strict';
import test from 'node:test';

import { frameAround, nextSliceRoot, zoomFrame } from '../src/viewport.ts';
import { chromeForMode, parseCameraParam, parseViewpoint, viewpointNoteText, viewpointQuery } from '../src/viewpoint.ts';

const full = { x: 0, y: 0, width: 840, height: 400 };

test('selecting keeps the neighborhood root until expand', () => {
  assert.equal(nextSliceRoot('target:cta', 'service:placement', 'select'), 'target:cta');
  assert.equal(nextSliceRoot('target:cta', 'service:placement', 'expand'), 'service:placement');
  assert.equal(nextSliceRoot('', 'target:cta', 'select'), 'target:cta');
});

test('focus frames a card without leaving the map, and zoom keeps the cursor point', () => {
  const framed = frameAround({ x: 700, y: 90 }, { width: 240, height: 160 }, full);
  assert.ok(framed.x + framed.width <= full.width);
  assert.ok(framed.y >= 0);
  const zoomed = zoomFrame(full, 2, { x: 100, y: 50 }, full);
  assert.ok(zoomed.width < full.width);
  assert.ok(zoomed.x <= 100 && 100 <= zoomed.x + zoomed.width);
});

test('a viewpoint link reopens the same object and refuses a missing id', () => {
  const versions = [{ id: 'v2', label: 'v2', nodes: [{ id: 'target:cta', label: 'Auto-assemble', kind: 'target' }], edges: [] }];
  const applied = parseViewpoint(new URLSearchParams('snapshot=v2&object=target:cta&mode=context'), versions);
  assert.equal(applied.status, 'applied');
  if (applied.status === 'applied') assert.equal(applied.mode, 'context');
  const missing = parseViewpoint(new URLSearchParams('snapshot=v2&object=target:gone&mode=logic'), versions);
  assert.equal(missing.status, 'missing-object');
  if (missing.status === 'missing-object') assert.equal(missing.objectId, 'target:gone');
  assert.equal(parseViewpoint(new URLSearchParams('snapshot=nope&object=target:cta'), versions).status, 'missing-snapshot');
  assert.equal(parseViewpoint(new URLSearchParams(''), versions).status, 'absent-query');
  const round = parseViewpoint(new URLSearchParams(viewpointQuery('v2', 'target:cta', 'logic')), versions);
  assert.equal(round.status, 'applied');
  const digest = 'a'.repeat(64);
  const carried = parseViewpoint(new URLSearchParams(viewpointQuery('v2', 'target:cta', 'space', 'Check the gap', '', digest)), versions);
  assert.equal(viewpointNoteText(carried, digest), 'Check the gap');
  assert.equal(viewpointNoteText(carried, 'b'.repeat(64)), '');
  assert.equal(viewpointNoteText(carried), '');
  const legacy = parseViewpoint(new URLSearchParams('snapshot=v2&object=target:cta&note=Legacy'), versions);
  assert.equal(legacy.status, 'applied');
  assert.equal(viewpointNoteText(legacy, digest), '');
  assert.equal(new URLSearchParams(viewpointQuery('v2', 'target:cta', 'space', 'Unbound')).has('note'), false);
  const refused = parseViewpoint(new URLSearchParams('snapshot=v2&object=target:gone&note=Check%20the%20gap'), versions);
  assert.equal(refused.status, 'missing-object');
  assert.equal(viewpointNoteText(refused), '');
  const opened = parseViewpoint(new URLSearchParams('snapshot=v2&object=target:cta'), versions);
  assert.equal(opened.status, 'applied');
  if (opened.status === 'applied') assert.equal(opened.mode, 'space');
  assert.deepEqual(chromeForMode('logic'), { dimension: 'logic', boardMode: 'design' });
  assert.deepEqual(chromeForMode('html'), { dimension: null, boardMode: 'prototype' });
  assert.deepEqual(chromeForMode('context'), { dimension: null, boardMode: 'more' });
  assert.equal(parseCameraParam('top').status, 'preset');
  assert.equal(parseCameraParam('nope').status, 'rejected');
  const pose = parseCameraParam('1.5,2,20,0,1,0');
  assert.equal(pose.status, 'pose');
  if (pose.status === 'pose') assert.equal(pose.pose.z, 20);
  const withCamera = parseViewpoint(new URLSearchParams('snapshot=v2&object=target:gone&camera=top'), versions);
  assert.equal(withCamera.status, 'missing-object');
});
