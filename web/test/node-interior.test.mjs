import assert from 'node:assert/strict';
import test from 'node:test';

import { interiorMarkup, nodeInterior, recordedReceipt, threadFromVersions, threadNewContent } from '../src/node-interior.ts';
import { readCapture } from '../src/capture.ts';
import { readFileSync } from 'node:fs';

const button = {
  description: 'Shown when the player starts assembly.',
  source: 'assembly.ts :: start',
  codeLinks: [{ path: 'assembly.ts', symbol: 'start' }],
  check: { revision: 'v1', method: 'browser', expected: 'The button runs.', observed: 'The button ran.' },
};

test('a recorded moment keeps its own frame, trigger, code, and receipt', () => {
  const cells = nodeInterior(button, true);
  assert.equal(cells.find(cell => cell.key === 'frame').text, '已记录画面');
  assert.match(cells.find(cell => cell.key === 'trigger').text, /starts assembly/);
  assert.match(cells.find(cell => cell.key === 'code').text, /assembly.ts :: start/);
  assert.match(cells.find(cell => cell.key === 'receipt').text, /button ran/);
});

test('a node without a frame or receipt does not borrow them', () => {
  const cells = nodeInterior({ description: '', source: '', codeLinks: [] }, false, '');
  assert.equal(cells.find(cell => cell.key === 'frame').text, '没有记录画面');
  assert.equal(cells.find(cell => cell.key === 'trigger').text, '没有记录触发条件');
  assert.equal(cells.find(cell => cell.key === 'code').text, '没有记录代码锚点');
  assert.equal(cells.find(cell => cell.key === 'receipt').text, '没有测试回执');
  const html = interiorMarkup(cells, 'data:image/png;base64,NEIGHBOR');
  assert.equal(html.includes('NEIGHBOR'), false);
  assert.equal(html.includes('<img'), false);
});

test('a model rank stays unverified and does not confirm an edge', () => {
  const thread = threadNewContent({
    addedNodeIds: ['target:camera', 'target:button'],
    receiptNodeIds: ['target:button'],
    candidates: [{ objectId: 'target:camera', source: 'camera.ts :: cut', rank: 1 }],
  });
  assert.match(thread.added[0], /target:button is new/);
  assert.deepEqual(thread.receipt, ['target:button is named by the test receipt.']);
  assert.equal(thread.receipt.some(line => line.includes('camera')), false);
  assert.match(thread.proposed[0].text, /ranks 1/);
  assert.match(thread.proposed[0].text, /未验证/);
  assert.equal(thread.proposed[0].verified, false);
  assert.equal(thread.proposed[0].confirmsEdge, false);
});

test('the synthetic moment frame belongs only to the three recorded targets', () => {
  const bundle = JSON.parse(readFileSync(new URL('../../examples/node-interior.bundle.json', import.meta.url), 'utf8'));
  const version = bundle.versions[0];
  const capture = readCapture(version.capture, version.nodes);
  assert.ok(capture);
  const framed = new Set(capture.hotspots.map(hotspot => hotspot.nodeId));
  assert.equal(framed.has('target:error'), true);
  assert.equal(framed.has('service:gap'), false);
  const gap = version.nodes.find(node => node.id === 'service:gap');
  const cells = nodeInterior(gap, framed.has(gap.id));
  assert.equal(cells.find(cell => cell.key === 'frame').text, '没有记录画面');
  assert.equal(cells.find(cell => cell.key === 'receipt').text, '没有测试回执');
  const thread = threadFromVersions(bundle.versions, [{ objectId: 'target:camera', source: 'camera.ts :: cutToStreet', rank: 1 }]);
  assert.equal(thread.receipt.some(line => line.startsWith('target:button ')), true);
  assert.equal(thread.receipt.some(line => line.startsWith('evidence:button-run ')), true);
  assert.equal(thread.receipt.some(line => line.startsWith('target:camera ')), false);
  assert.equal(thread.receipt.some(line => line.startsWith('target:error ')), false);
  const button = version.nodes.find(node => node.id === 'target:button');
  const buttonCells = nodeInterior(button, true, recordedReceipt(button.id, version.nodes, version.edges));
  assert.match(buttonCells.find(cell => cell.key === 'receipt').text, /button ran/);
  const error = version.nodes.find(node => node.id === 'target:error');
  const errorCells = nodeInterior(error, true, recordedReceipt(error.id, version.nodes, version.edges));
  assert.equal(errorCells.find(cell => cell.key === 'receipt').text, '没有测试回执');
  assert.equal(thread.proposed[0].confirmsEdge, false);
});

test('only direct scoped evidence can supply a different node receipt', () => {
  const subject = { id: 'target:gap', kind: 'target' };
  const neighbor = { id: 'evidence:other', kind: 'evidence', check: button.check };
  const nodes = [subject, neighbor];
  const scoped = { from: subject.id, to: neighbor.id, type: 'supportedBy' };
  for (const edge of [
    { ...scoped, type: 'dependsOn' },
    { ...scoped, type: 'dependsOn', inferred: true },
    { ...scoped, inferred: true },
    { ...scoped, confirmation: { state: 'stale' } },
    { ...scoped, from: neighbor.id, to: subject.id },
  ]) {
    assert.equal(recordedReceipt(subject.id, nodes, [edge]), '');
    assert.equal(nodeInterior(subject, false, recordedReceipt(subject.id, nodes, [edge]))
      .find(cell => cell.key === 'receipt').recorded, false);
  }
  assert.match(recordedReceipt(subject.id, nodes, [scoped]), /The button ran.*v1.*browser/);
  assert.match(recordedReceipt(subject.id, [{ ...subject, check: button.check }]), /The button ran/);
});
