import assert from 'node:assert/strict';
import test from 'node:test';

import { objectReading } from '../src/reading.ts';

const surface = { id: 'target:panel', label: 'Panel', kind: 'target' };
const service = { id: 'service:place', label: 'Placement', kind: 'service' };
const further = { id: 'data:layout', label: 'Layout', kind: 'data' };
const record = { id: 'evidence:check', label: 'Join check', kind: 'evidence' };

test('a reading names the object, its direct dependency, and its record, and skips the next hop', () => {
  const version = {
    id: 'v1',
    label: 'v1',
    nodes: [surface, service, further, record],
    edges: [
      { from: 'target:panel', to: 'service:place', type: 'dependsOn' },
      { from: 'service:place', to: 'data:layout', type: 'readsFrom' },
      { from: 'target:panel', to: 'evidence:check', type: 'supportedBy', confirmation: { state: 'unresolved' } },
    ],
  };
  const lines = objectReading(version, 'target:panel');
  assert.equal(lines[0].role, 'object');
  assert.match(lines[0].text, /surface object/);
  assert.equal(lines[0].confirmed, true);
  assert.equal(lines.filter(line => line.role === 'dependency').length, 1);
  assert.match(lines[1].text, /depends on Placement/);
  assert.match(lines[1].text, /The link is declared/);
  assert.equal(lines[1].basis, 'declared');
  assert.equal(lines[1].confirmed, false);
  assert.equal(lines.at(-1).role, 'record');
  assert.equal(lines.at(-1).confirmed, false);
  assert.match(lines.at(-1).text, /未验证/);
  assert.equal(lines.some(line => line.text.includes('Layout')), false);
});

test('a gap with no run receipt says the cause is unknown and does not confirm the ground link', () => {
  const version = {
    id: 'landing',
    label: 'Landing',
    nodes: [
      { id: 'target:character', label: 'Landing character', kind: 'target', description: 'The cause is unknown because no run receipt was supplied.' },
      { id: 'target:ground', label: 'Ground', kind: 'target' },
    ],
    edges: [{ from: 'target:character', to: 'target:ground', type: 'dependsOn', inferred: true }],
  };
  const lines = objectReading(version, 'target:character');
  assert.match(lines[0].text, /cause is unknown/);
  assert.equal(lines[0].confirmed, false);
  assert.equal(lines[1].confirmed, false);
  assert.match(lines[1].text, /未验证/);
});

test('a recorded observation keeps an inferred link unverified in name only as a receipt', () => {
  const version = {
    id: 'v1',
    label: 'v1',
    nodes: [surface, { ...service, check: { revision: 'v1', method: 'test', expected: 'runs', observed: 'ran' } }],
    edges: [{ from: 'target:panel', to: 'service:place', type: 'dependsOn', inferred: true }],
  };
  const lines = objectReading(version, 'target:panel');
  assert.equal(lines[1].basis, 'receipt');
  assert.match(lines[1].text, /test receipt is recorded/);
  assert.equal(lines[1].confirmed, false);
  assert.equal(lines[1].text.includes('未验证'), false);
});

test('a missing object is not a confirmed surface, and an unknown id has no reading', () => {
  const version = { id: 'v1', label: 'v1', nodes: [{ ...surface, status: 'missing' }], edges: [] };
  const lines = objectReading(version, 'target:panel');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].confirmed, false);
  assert.match(lines[0].text, /missing/);
  assert.deepEqual(objectReading(version, 'target:absent'), []);
});
