import assert from 'node:assert/strict';
import test from 'node:test';
import { assemble, fixtureCore, fixtureCandidates, isAssemblySnapshot } from '../src/assembly.ts';

test('first run rejects A for overlap and installs edge-adjacent B without moving the core',()=>{
  const run=assemble('test-run','v2');
  assert.equal(run.id,'test-run');
  assert.equal(run.snapshot,'v2');
  assert.deepEqual(run.observations.map(({candidate,result,overlaps})=>[candidate.id,result,overlaps]),[
    ['A','overlap',[[0,0]]],['B','placed',[]],
  ]);
  assert.deepEqual(run.installed,fixtureCandidates[1]);
  assert.deepEqual(run.occupied,[[0,0],[1,0],[2,0]]);
  assert.deepEqual(fixtureCore,[[0,0]]);
});

test('diagonal contact is not an edge and a failed search does not change occupancy',()=>{
  const run=assemble('test-run','v2',[[0,0]],[{id:'diagonal',cells:[[1,1]]}]);
  assert.equal(run.observations[0].result,'no-edge-contact');
  assert.equal(run.installed,undefined);
  assert.deepEqual(run.occupied,[[0,0]]);
});

test('assembly stops at the first legal candidate',()=>{
  const run=assemble('test-run','v2',[[0,0]],[{id:'first',cells:[[-1,0]]},{id:'later',cells:[[1,0]]}]);
  assert.equal(run.installed.id,'first');
  assert.equal(run.observations.length,1);
});

test('execution is only available for the known assembly snapshot',()=>{
  const nodes=['target:hero','target:cta','target:flow-review','component:assembly-panel','service:placement','data:assembly-layout'].map(id=>({id}));
  assert(isAssemblySnapshot({id:'v2',nodes}));
  assert(!isAssemblySnapshot({id:'v1',nodes}));
  assert(!isAssemblySnapshot({id:'v2',nodes:nodes.slice(0,3)}));
  assert(!isAssemblySnapshot({id:'v2',nodes:[{id:'target:imported-app'}]}));
});
