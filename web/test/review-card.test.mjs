import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { cardFacts, createReviewCard, readReviewCard } from '../src/review-card.ts';

const digest = raw => createHash('sha256').update(raw).digest('hex');
const anchor = { snapshotId: 'before', objectId: 'control:select' };
const next = { snapshotId: 'after', objectId: 'control:renamed' };
const bound = (raw, a = anchor) => JSON.stringify({schemaVersion: 1, anchor: { ...a, bundleSha256: digest(raw) }, title:'Selected message', actual:'Incorrect branch.'});
const expected = {revision:'r2',method:'browser',expected:'reject stale selection',observed:'rejected'};
const testNode = (id, check = expected) => ({ id, label: id, kind: 'evidence', check });
const object = id => ({ id, label: 'Same name', kind: 'target', description: 'When the row is selected.', codeLinks: [{ path: 'src/route.rs', symbol: 'accept' }] });
const b = JSON.stringify({schemaVersion:'1.0.0',versions:[{ id:anchor.snapshotId,nodes:[object(anchor.objectId)],edges:[] }]}) + '\n';
const a = JSON.stringify({schemaVersion:1,versions:[{ id:next.snapshotId,nodes:[
  object(next.objectId), object('control:nearby'), testNode('correct'), testNode('candidate'), testNode('reverse'), testNode('unrelated'),testNode('unknown', {...expected, observed:''}),
],edges:[
  { from:next.objectId,to:'correct',type:'supportedBy' },
  { from:next.objectId,to:'unknown',type:'supportedBy' },
  { from:next.objectId,to:'candidate',type:'supportedBy',inferred:true },
  { from:'reverse',to:next.objectId,type:'supportedBy' },
  { from:'control:nearby',to:'unrelated',type:'supportedBy' },
] }]});

test('an independently opened card keeps exact original bytes and separate scoped evidence', async () => {
  const f = bound(b) + '\n';
  const c = await createReviewCard(f,b,a,next);
  assert.equal(c.findingId,digest(f));
  assert.equal(c.beforeDigest,digest(b));
  const recovered = await readReviewCard(c.raw);
  assert.equal(recovered.after.node.id,next.objectId);
  assert.deepEqual(cardFacts(recovered.before).checks,[]);
  assert.deepEqual(cardFacts(recovered.after).checks.map(row => row.label),['correct','unknown']);
  assert.equal(cardFacts(recovered.after).checks[1].check.observed,'');
  assert.deepEqual(cardFacts(recovered.after).code,['src/route.rs :: accept']);
  assert.equal(JSON.parse(c.raw).before.json,b);
});

test('changed bytes and a forged original anchor fail, and missing counterpart does not borrow a near match', async () => {
  const c = await createReviewCard(bound(b),b,a,{ ...next, objectId:'not-found' });
  assert.equal(c.after.node,undefined);
  const altered = JSON.parse(c.raw);
  altered.after.json += ' ';
  await assert.rejects(() => readReviewCard(JSON.stringify(altered)),/Comparison bundle digest mismatch/);
  await assert.rejects(() => createReviewCard(bound(b),b+' ',a,next),/Original bundle digest mismatch/);
  altered.after.json = a;
  altered.before.objectId = 'forged';
  await assert.rejects(() => readReviewCard(JSON.stringify(altered)),/Finding anchor does not match/);
  const changedSelection = JSON.parse(c.raw);
  changedSelection.after.objectId = 'control:nearby';
  await assert.rejects(() => readReviewCard(JSON.stringify(changedSelection)),/Comparison selection digest mismatch/);
  await assert.rejects(() => readReviewCard(c.raw.replace('"schemaVersion":1','"schemaVersion":0,"schemaVersion":1')), /Duplicate JSON key/);
});

test('ambiguous IDs fail and a same-snapshot comparison is not a fix', async () => {
  const duplicate = JSON.parse(a);
  duplicate.versions[0].nodes.push(object(next.objectId));
  await assert.rejects(() => createReviewCard(bound(b),b,JSON.stringify(duplicate),next),/Ambiguous object/);
  await assert.rejects(() => createReviewCard(bound(b),b,b,anchor),/different comparison revision/);
});

test('a new container is not a changed snapshot; real changes can reuse its ID', async () => {
  const same = JSON.parse(b);
  const snapshot = same.versions[0];
  // Reorder the snapshot's keys and add a different, unselected snapshot.
  same.versions[0] = { edges: snapshot.edges, nodes: snapshot.nodes, id: snapshot.id };
  same.versions.push({ id:'unrelated', nodes:[], edges:[] });
  await assert.rejects(() => createReviewCard(bound(b), b, b + ' ', anchor), /Selected snapshot has not changed/);
  await assert.rejects(() => createReviewCard(bound(b), b, JSON.stringify(same), anchor), /Selected snapshot has not changed/);
  same.versions[0].nodes[0].description = 'A genuine change in the selected snapshot.';
  const card = await createReviewCard(bound(b), b, JSON.stringify(same), anchor);
  assert.equal(card.after.node.description, 'A genuine change in the selected snapshot.');
});

test('the cap applies to the serialized card even when both packages fit individually', async () => {
  const max = 8 * 1024 * 1024;
  function large(raw) {
    const parsed = JSON.parse(raw);
    parsed.versions[0].notes = '"'.repeat(2_096_700);
    return JSON.stringify(parsed);
  }
  const left = large(b), right = large(a);
  assert.ok(Buffer.byteLength(left) < max && Buffer.byteLength(right) < max);
  await assert.rejects(() => createReviewCard(bound(left), left, right, next),
    /Combined review card exceeds 8 MiB.*complete finding and both bundles/);
});
