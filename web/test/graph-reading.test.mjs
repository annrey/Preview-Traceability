import assert from 'node:assert/strict';
import test from 'node:test';

import { kindCounts, recordCountLabel, scopeLine } from '../src/graph-reading.ts';

test('legend counts only kinds that are drawn, most numerous first', () => {
  const rows = kindCounts([
    { kind: 'service' },
    { kind: 'target' },
    { kind: 'service' },
    { kind: 'target' },
    { kind: 'data' },
  ]);
  assert.deepEqual(rows, [
    { kind: 'service', count: 2 },
    { kind: 'target', count: 2 },
    { kind: 'data', count: 1 },
  ]);
  assert.deepEqual(kindCounts([]), []);
  assert.equal(kindCounts([{ kind: 'evidence' }]).some(row => row.kind === 'decision'), false);
});

test('scope names a truncated neighborhood and a complete snapshot differently', () => {
  assert.equal(scopeLine({ shownNodes: 8, snapshotNodes: 40, shownEdges: 12, limited: true }),
    'Neighborhood · 8 of 40 objects · 12 links · more outside this view');
  assert.equal(scopeLine({ shownNodes: 8, snapshotNodes: 8, shownEdges: 1, limited: false }),
    'Whole snapshot · 8 objects · 1 link');
  assert.equal(scopeLine({ shownNodes: 3, snapshotNodes: 8, shownEdges: 2, limited: false }).includes('more outside'), false);
  assert.match(scopeLine({ shownNodes: 3, snapshotNodes: 8, shownEdges: 2, limited: false }), /^Neighborhood · 3 of 8 objects/);
});

test('the details count names supporting records, and an empty selection does not invent one', () => {
  assert.equal(recordCountLabel(null), 'No object selected');
  assert.equal(recordCountLabel(1), '1 supporting record');
  assert.equal(recordCountLabel(0), '0 supporting records');
});
