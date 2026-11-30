import test from 'node:test';
import assert from 'node:assert/strict';
import { appendEvent, readEvents, queueState } from '../src/qa-events.ts';
class Store { map = new Map(); get length(){return this.map.size} key(i){return [...this.map.keys()][i] ?? null} getItem(k){return this.map.get(k) ?? null} setItem(k,v){this.map.set(k,v)} }
const base = {schemaVersion:1,id:'one',findingId:'a'.repeat(64),bundleDigest:'b'.repeat(64),createdAt:'2026-11-30T00:00:00Z',kind:'link',candidateSnapshotId:'v2'};
test('readback is idempotent and conflicting IDs and digests fail', () => {
 const s=new Store(); appendEvent(s,base); appendEvent(s,base); assert.equal(s.length,1);
 assert.throws(()=>appendEvent(s,{...base,candidateSnapshotId:'v3'}),/different content/);
 assert.throws(()=>readEvents(s,base.findingId,'c'.repeat(64)),/digest/);
 assert.equal(queueState(readEvents(s,base.findingId,base.bundleDigest)),'awaiting');
 const retest={...base,id:'two',createdAt:'2026-11-30T00:01:00Z',kind:'retest',outcome:'fail',scope:'selected message',source:'fixture-simulation',evidence:'fixture:1'};
 appendEvent(s,retest); assert.equal(queueState(readEvents(s,base.findingId,base.bundleDigest)),'failed');
 assert.equal(queueState([base,{...retest,evidence:''}]),'missing');
 assert.equal(queueState([base,{...retest,candidateSnapshotId:'v3'}]),'awaiting');
});
test('malformed event storage fails visibly',()=>{const s=new Store();s.setItem('preview-qa-event-v1:bad','{}');assert.throws(()=>readEvents(s,base.findingId,base.bundleDigest),/damaged/)});
