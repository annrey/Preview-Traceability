import test from 'node:test';
import assert from 'node:assert/strict';
import { createPathMotion } from '../src/path-motion.ts';

test('ordered hops share a finite clock when a different renderer asks for the current frame', () => {
  const motion = createPathMotion();
  const found = { status: 'found', edges: ['A → B', 'B → C'] };
  motion.start(found, 1000);
  assert.deepEqual(motion.sample(found, 1260, false), { hop: 0, progress: .5 });
  assert.deepEqual(motion.sample(found, 1520, false), { hop: 1, progress: 0 });
  assert.deepEqual(motion.sample(found, 1780, false), { hop: 1, progress: .5 });
  assert.equal(motion.sample(found, 2040, false), null);
  motion.start(found, 2600);
  assert.deepEqual(motion.sample(found, 2600, false), { hop: 0, progress: 0 });
});

test('candidate, stale and reduced-motion paths cannot animate', () => {
  const motion = createPathMotion();
  const found = { status: 'found', edges: ['A → B'] };
  motion.start(found, 0);
  assert.equal(motion.sample({ ...found }, 50, false), null);
  assert.equal(motion.sample(null, 50, false), null);
  assert.equal(motion.sample(found, 50, true), null);
  for (const status of ['no_path','inferred_only']) {
    const other = { status, edges: ['A → B'] };
    motion.start(other, 10);
    assert.equal(motion.sample(other, 20, false), null);
    assert.equal(motion.sample(found, 20, false), null);
  }
});
