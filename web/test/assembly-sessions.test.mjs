import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssemblySessions } from '../src/assembly-sessions.ts';
import { receiptForRun } from '../src/assembly.ts';

test('start and reset publish only actual changes; old receipts survive subsequent runs', () => {
  let n = 0;
  const sessions = createAssemblySessions(() => `run-${++n}`);
  const scope = { bundle: {}, snapshotId: 'v2' };
  const seen = [];
  const unsubscribe = sessions.subscribe(change => {
    assert.equal(sessions.get(change.scope), change.run);
    seen.push(change.kind);
  });
  assert.equal(sessions.reset(scope), false);
  assert.equal(sessions.start(scope), true);
  assert.equal(sessions.start(scope), false);
  const frozen = receiptForRun(sessions.get(scope));
  assert.equal(sessions.reset(scope), true);
  assert.equal(sessions.reset(scope), false);
  assert.equal(sessions.start(scope), true);
  assert.equal(sessions.get(scope).id, 'run-2');
  assert.equal(frozen.runId, 'run-1');
  assert.equal(frozen.provenance, 'self-reported-workbench-observation');
  assert.deepEqual(seen, ['started', 'reset', 'started']);
  unsubscribe();
  sessions.reset(scope);
  assert.equal(seen.length, 3);
});

test('a reused snapshot ID cannot read or reset a run from another bundle', () => {
  const sessions = createAssemblySessions(() => 'local');
  const a = { bundle: {}, snapshotId: 'v2' };
  const b = { bundle: {}, snapshotId: 'v2' };
  const otherSnapshot = { bundle: a.bundle, snapshotId: 'v1' };
  sessions.start(a);
  assert.equal(sessions.get(b), undefined);
  assert.equal(sessions.get(otherSnapshot), undefined);
  assert.equal(sessions.reset(b), false);
  assert.equal(sessions.get(a).snapshot, 'v2');
});
