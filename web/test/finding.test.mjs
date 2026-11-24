import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bundleSha256Hex, createFinding } from '../src/finding.ts';

const anchor = { snapshotId: 'v2', objectId: 'target:cta', runId: 'local-run-001', candidateId: 'A' };
const input = { title: ' Check overlap clarity ', reproduction: 'Run Auto-assemble.', expected: 'Show the rejection reason.', actual: 'The result needs review.' };

test('exports just the explicit anchor and author-entered finding text', () => {
  const fromUi = {...input, rawLog: 'not for export'};
  const draft = createFinding({...anchor, localFile: '/not-for-export'}, fromUi);
  assert.deepEqual(draft, {...input, schemaVersion: 1, anchor, title: 'Check overlap clarity'});
  assert(!JSON.stringify(draft).includes('not-for-export'));
  assert(!JSON.stringify(draft).includes('not for export'));
});

test('keeps object-only findings valid and requires a run for a candidate', () => {
  assert.deepEqual(createFinding({snapshotId:'v2', objectId:'target:cta'}, input).anchor, {snapshotId:'v2', objectId:'target:cta'});
  assert.throws(() => createFinding({snapshotId:'v2', objectId:'target:cta', candidateId:'A'}, input), /requires a run/);
});

test('rejects blank and oversized fields, counting Unicode code points', () => {
  assert.throws(() => createFinding(anchor, {...input, actual:'  '}), /Actual behavior/);
  assert.doesNotThrow(() => createFinding(anchor, {...input, title:'💡'.repeat(200)}));
  assert.throws(() => createFinding(anchor, {...input, title:'💡'.repeat(201)}), /Title/);
  assert.throws(() => createFinding({...anchor, objectId:'x'.repeat(129)}, input), /Object ID/);
  for (const field of ['snapshotId', 'objectId']) {
    assert.doesNotThrow(() => createFinding({...anchor, [field]:'界'.repeat(128)}, input));
    assert.throws(() => createFinding({...anchor, [field]:'界'.repeat(129)}, input));
  }
});

test('does not silently change the stable object ID', () => {
  const existing = {...anchor, objectId:' target:cta '};
  assert.equal(createFinding(existing,input).anchor.objectId,existing.objectId);
});

test('binds the finding to the exact bundle bytes via SHA-256', async () => {
  const bytes = new TextEncoder().encode('{"schemaVersion":1,"versions":[]}');
  const hex = await bundleSha256Hex(bytes);
  assert.equal(hex, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(createFinding({...anchor, bundleSha256: hex}, input).anchor.bundleSha256, hex);
  assert.throws(() => createFinding({...anchor, bundleSha256: 'XYZ'}, input), /Bundle SHA-256/);
  assert.throws(() => createFinding({...anchor, bundleSha256: hex.toUpperCase()}, input), /Bundle SHA-256/);
});
