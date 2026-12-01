import assert from 'node:assert/strict';
import test from 'node:test';

import { compareChapters, decideCompareBase, diffCodeLinks, diffLinks, diffNodeFields, evidenceCheckRows } from '../src/compare.ts';
import { checkStripMarkup } from '../src/views/compare-panel.ts';

const target = { id: 'target:start-control', label: 'Start', kind: 'target' };

function version(id, nodes, edges) {
  return { id, label: id, nodes, edges };
}

test('field diffs separate added, removed, changed, and unchanged values', () => {
  const before = { ...target, description: 'old', source: 'src/a.ts' };
  const after = { ...target, description: 'new', contextLabel: 'Launcher' };
  const rows = Object.fromEntries(diffNodeFields(before, after).map(row => [row.field, row]));
  assert.equal(rows.label.state, 'unchanged');
  assert.equal(rows.description.state, 'changed');
  assert.equal(rows.description.before, 'old');
  assert.equal(rows.description.after, 'new');
  assert.equal(rows.contextLabel.state, 'added');
  assert.equal(rows.source.state, 'removed');
  assert.equal(rows.status.state, 'unchanged');
});

test('codeLinks compare as a set, so reordering is not a change', () => {
  const one = { path: 'a.ts', symbol: 'x' };
  const two = { path: 'b.ts', symbol: 'y', revision: 'v2' };
  const before = { ...target, codeLinks: [one, two] };
  const reordered = { ...target, codeLinks: [two, one] };
  assert(diffCodeLinks(before, reordered).every(row => row.state === 'unchanged'));
  const dropped = { ...target, codeLinks: [two] };
  const rows = diffCodeLinks(before, dropped);
  assert.equal(rows.find(row => row.key.includes('"a.ts"')).state, 'removed');
  const added = diffCodeLinks(dropped, before);
  assert.equal(added.find(row => row.key.includes('"a.ts"')).state, 'added');
});

test('link diffs keep direction and type, independent of edge order', () => {
  const shared = { from: 'target:start-control', to: 'service:launcher', type: 'dependsOn' };
  const dropped = { from: 'service:launcher', to: 'data:health-response', type: 'readsFrom' };
  const gained = { from: 'service:launcher', to: 'service:process-identity', type: 'dependsOn' };
  const nodes = [
    target,
    { id: 'service:launcher', label: 'Launcher', kind: 'service' },
    { id: 'data:health-response', label: 'Health', kind: 'data' },
    { id: 'service:process-identity', label: 'Process identity', kind: 'service' },
  ];
  const v1 = version('v1', nodes, [shared, dropped]);
  const v2 = version('v2', nodes, [gained, shared]);
  const rows = diffLinks(v1, v2, 'service:launcher');
  const key = row => `${row.direction}|${row.type}|${row.otherId}`;
  const byKey = Object.fromEntries(rows.map(row => [key(row), row.state]));
  assert.equal(byKey['incoming|dependsOn|target:start-control'], 'unchanged');
  assert.equal(byKey['outgoing|readsFrom|data:health-response'], 'removed');
  assert.equal(byKey['outgoing|dependsOn|service:process-identity'], 'added');
  const v1shuffled = version('v1', nodes, [dropped, shared]);
  const v2shuffled = version('v2', nodes, [shared, gained]);
  assert.deepEqual(diffLinks(v1, v2, 'service:launcher').map(key), diffLinks(v1shuffled, v2shuffled, 'service:launcher').map(key));
});

test('a link whose confirmation state changes reports changed, never unchanged', () => {
  const declared = { from: 'target:start-control', to: 'service:launcher', type: 'dependsOn' };
  const unresolved = { ...declared, confirmation: { state: 'unresolved' } };
  const nodes = [target, { id: 'service:launcher', label: 'Launcher', kind: 'service' }];
  const rows = diffLinks(version('v1', nodes, [declared]), version('v2', nodes, [unresolved]), 'target:start-control');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, 'changed');
  assert.equal(rows[0].edgeState, 'declared');
});

test('duplicate links collapse to the most confirmed state regardless of edge order', () => {
  const nodes = [target, { id: 'service:launcher', label: 'Launcher', kind: 'service' }];
  const unresolved = { from: 'target:start-control', to: 'service:launcher', type: 'dependsOn', confirmation: { state: 'unresolved' } };
  const stale = { from: 'target:start-control', to: 'service:launcher', type: 'dependsOn', confirmation: { state: 'stale' } };
  const forward = diffLinks(version('v1', nodes, [unresolved, stale]), version('v2', nodes, [unresolved, stale]), 'target:start-control');
  const reversedOrder = diffLinks(version('v1', nodes, [stale, unresolved]), version('v2', nodes, [stale, unresolved]), 'target:start-control');
  assert.equal(forward.length, 1);
  assert.equal(forward[0].edgeState, 'unresolved');
  assert.deepEqual(forward.map(row => [row.direction, row.type, row.otherId, row.edgeState, row.state]),
    reversedOrder.map(row => [row.direction, row.type, row.otherId, row.edgeState, row.state]));
});

test('evidence check rows keep unchecked records visible as Not-tested rows', () => {
  const checked = {
    id: 'evidence:reject', label: 'Reject incompatible instance', kind: 'evidence',
    check: { revision: 'v2', method: 'cli', expected: 'rejected', observed: 'rejected as expected' },
  };
  const unchecked = { id: 'evidence:walkthrough', label: 'Browser walkthrough', kind: 'evidence' };
  const unrelated = { id: 'evidence:other', label: 'Other', kind: 'evidence' };
  const v = version('v2', [target, checked, unchecked, unrelated], [
    { from: 'target:start-control', to: 'evidence:reject', type: 'supportedBy' },
    { from: 'target:start-control', to: 'evidence:walkthrough', type: 'supportedBy' },
  ]);
  const rows = evidenceCheckRows(v, 'target:start-control');
  assert.deepEqual(rows.map(row => row.evidenceId), ['evidence:reject', 'evidence:walkthrough']);
  assert.equal(rows[0].check.method, 'cli');
  assert.equal(rows[1].check, undefined);
  assert.equal(rows[0].snapshot, 'v2');
});

test('check rows classify confirmed support, candidates, and adjacent context by the edge', () => {
  const confirmedEvidence = {
    id: 'evidence:confirmed', label: 'Confirmed', kind: 'evidence',
    check: { revision: 'v2', method: 'cli', expected: 'ok', observed: 'ok' },
  };
  const unresolvedEvidence = {
    id: 'evidence:unresolved', label: 'Unresolved', kind: 'evidence',
    check: { revision: 'v2', method: 'cli', expected: 'ok', observed: 'ok' },
  };
  const adjacentEvidence = { id: 'evidence:adjacent', label: 'Adjacent', kind: 'evidence' };
  const v = version('v2', [target, confirmedEvidence, unresolvedEvidence, adjacentEvidence], [
    { from: 'target:start-control', to: 'evidence:confirmed', type: 'supportedBy' },
    { from: 'target:start-control', to: 'evidence:unresolved', type: 'supportedBy', confirmation: { state: 'unresolved' } },
    // Same record, wrong direction: evidence pointing at the object is not support.
    { from: 'evidence:adjacent', to: 'target:start-control', type: 'supportedBy' },
  ]);
  const rows = Object.fromEntries(evidenceCheckRows(v, 'target:start-control').map(row => [row.evidenceId, row]));
  assert.equal(rows['evidence:confirmed'].support, 'confirmed');
  assert.equal(rows['evidence:confirmed'].edgeState, 'declared');
  assert.equal(rows['evidence:unresolved'].support, 'candidate');
  assert.equal(rows['evidence:unresolved'].edgeState, 'unresolved');
  assert.equal(rows['evidence:adjacent'].support, 'adjacent');
  assert.equal(rows['evidence:adjacent'].direction, 'incoming');
});

test('a non-support relation never classifies as support even when confirmed', () => {
  const related = { id: 'evidence:related', label: 'Related', kind: 'evidence' };
  const v = version('v2', [target, related], [
    { from: 'target:start-control', to: 'evidence:related', type: 'documentedBy' },
  ]);
  const rows = evidenceCheckRows(v, 'target:start-control');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].support, 'adjacent');
  assert.equal(rows[0].relation, 'documentedBy');
});

test('absence wording is narrow: no check vs identified-but-not-run', () => {
  const rows = [
    { snapshot: 'v2', evidenceId: 'e1', evidenceLabel: 'NoCheck', relation: 'supportedBy', direction: 'outgoing', edgeState: 'confirmed', support: 'confirmed' },
    { snapshot: 'v2', evidenceId: 'e2', evidenceLabel: 'NotRun', relation: 'supportedBy', direction: 'outgoing', edgeState: 'confirmed', support: 'confirmed', check: { revision: 'v2', method: 'cli', expected: 'x', observed: '' } },
  ];
  const html = checkStripMarkup(rows);
  assert(html.includes('No check recorded.'), 'absent check wording');
  assert(html.includes('Not run'), 'identified-but-unexecuted wording');
  assert(!html.includes('Not tested'), 'vague wording retired');
});

test('documentation never masks forward support regardless of edge order', () => {
  const evidence = { id: 'evidence:one', label: 'One', kind: 'evidence' };
  const tgt = { id: 'target:x', label: 'X', kind: 'target' };
  const support = { from: 'target:x', to: 'evidence:one', type: 'supportedBy', confirmation: { state: 'confirmed' } };
  const doc = { from: 'target:x', to: 'evidence:one', type: 'documentedBy', confirmation: { state: 'confirmed' } };
  for (const edges of [[support, doc], [doc, support]]) {
    const v = { id: 'v1', label: 'V', nodes: [tgt, evidence], edges };
    const rows = evidenceCheckRows(v, 'target:x');
    assert.equal(rows[0].support, 'confirmed', `order ${edges[0].type} first`);
    assert.equal(rows[0].relation, 'supportedBy');
  }
});

test('a compare base stays with its object and clears for a different object', () => {
  const kept = decideCompareBase({
    compareBase: 'v1',
    boundObjectId: 'target:start',
    selectedObjectId: 'target:start',
    otherSnapshotIds: ['v1', 'v3'],
  });
  assert.equal(kept.result, 'applies');
  assert.equal(kept.compareBase, 'v1');
  assert.equal(kept.boundObjectId, 'target:start');

  // The new object's id equals the previous snapshot id. Keeping "v1"
  // would look like the reviewer chose that snapshot for this object.
  const moved = decideCompareBase({
    compareBase: 'v1',
    boundObjectId: 'target:start',
    selectedObjectId: 'v1',
    otherSnapshotIds: ['v1', 'v3'],
  });
  assert.equal(moved.result, 'clearedForDifferentObject');
  assert.equal(moved.compareBase, '');
  assert.equal(moved.boundObjectId, 'v1');

  const sameObjectLostBase = decideCompareBase({
    compareBase: 'v1',
    boundObjectId: 'target:start',
    selectedObjectId: 'target:start',
    otherSnapshotIds: ['v3'],
  });
  assert.equal(sameObjectLostBase.result, 'inactive');
  assert.equal(sameObjectLostBase.compareBase, '');
  assert.equal(sameObjectLostBase.boundObjectId, 'target:start');
});

test('confirmed documentation never hides a candidate support association', () => {
  const evidence = { id: 'evidence:one', label: 'One', kind: 'evidence' };
  const tgt = { id: 'target:x', label: 'X', kind: 'target' };
  const candidateSupport = { from: 'target:x', to: 'evidence:one', type: 'supportedBy', confirmation: { state: 'unresolved' } };
  const confirmedDoc = { from: 'target:x', to: 'evidence:one', type: 'documentedBy', confirmation: { state: 'confirmed' } };
  for (const edges of [[candidateSupport, confirmedDoc], [confirmedDoc, candidateSupport]]) {
    const v = { id: 'v1', label: 'V', nodes: [tgt, evidence], edges };
    const rows = evidenceCheckRows(v, 'target:x');
    assert.equal(rows[0].support, 'candidate', 'candidate stays visible as candidate');
    assert.equal(rows[0].relation, 'supportedBy');
  }
});

test('comparison chapters put a missing object and a confirmation change ahead of a field edit', () => {
  const beforeNode = { id: 'target:x', label: 'Before', kind: 'target' };
  const afterNode = { id: 'target:x', label: 'After', kind: 'target' };
  const service = { id: 'service:one', label: 'One', kind: 'service' };
  const declared = { from: 'target:x', to: 'service:one', type: 'dependsOn' };
  const unresolved = { ...declared, confirmation: { state: 'unresolved' } };
  const present = compareChapters(
    { id: 'v1', label: 'First', nodes: [beforeNode, service], edges: [declared] },
    { id: 'v2', label: 'Second', nodes: [afterNode, service], edges: [unresolved] },
    'target:x',
  );
  assert.deepEqual(present.map(chapter => chapter.id), ['confirmation', 'fields']);
  const missing = compareChapters(
    { id: 'v1', label: 'First', nodes: [beforeNode], edges: [] },
    { id: 'v2', label: 'Second', nodes: [], edges: [] },
    'target:x',
  );
  assert.equal(missing[0].id, 'presence');
  assert.match(missing[0].detail, /original id/);
  const quiet = compareChapters(
    { id: 'v1', label: 'First', nodes: [beforeNode], edges: [] },
    { id: 'v2', label: 'Second', nodes: [{ ...beforeNode }], edges: [] },
    'target:x',
  );
  assert.deepEqual(quiet, []);
});
