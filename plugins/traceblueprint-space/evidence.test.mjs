import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveEvidence, fields } from './evidence.mjs';

const scope = {build:'B', scene:'riverside', run:'outage-01', object:'main-gate', check:'gate-outage', sha:'build-digest'};
const pass = {...scope, pass:true};
test('returns exact receipt even when search ranks another run first', () => {
  assert.deepEqual(resolveEvidence(scope, [{...pass,run:'other'},pass]), {kind:'matched',receipt:pass});
});
test('requires every scope field to be known and match', () => {
  for (const field of fields) {
    assert.notEqual(resolveEvidence(scope, [{...pass,[field]:'unrelated'}]).kind, 'matched', field);
    assert.equal(resolveEvidence({...scope,[field]:undefined},[pass]).kind,'unknown',field);
  }
});
test('explains why another run does not verify the current one', () => {
  assert.deepEqual(resolveEvidence(scope, [{...pass,run:'other'}]),{kind:'different-run'});
});
test('does not pick a winner between conflicting exact receipts', () => {
  assert.deepEqual(resolveEvidence(scope, [pass,{...pass,pass:false}]), {kind:'ambiguous'});
});
