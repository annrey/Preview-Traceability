import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { assemble, fixtureCore, fixtureCandidates, isAssemblySnapshot, newRunId, receiptForRun } from '../src/assembly.ts';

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

test('same snapshot and node IDs do not authorize assembly execution',()=>{
  const nodes=['target:hero','target:cta','target:flow-review','component:assembly-panel','service:placement','data:assembly-layout'].map(id=>({id}));
  const lookalike={id:'v2',nodes};
  for(const mode of ['read-only',null,'unknown','Assembly-Demo','assembly-demo, read-only']){
    assert(!isAssemblySnapshot(mode,lookalike));
  }
  assert(!isAssemblySnapshot('assembly-demo',{id:'v2',nodes:nodes.slice(0,3)}));
});

test('exact fixture is read-only when imported; the built-in mode enables only v2',()=>{
  const {versions:[v1,v2]}=JSON.parse(readFileSync(new URL('../../examples/demo.bundle.json',import.meta.url),'utf8'));
  assert.equal(v1.id,'v1');
  assert.equal(v2.id,'v2');
  assert(!isAssemblySnapshot('read-only',v2));
  assert(!isAssemblySnapshot(null,v2));
  assert(!isAssemblySnapshot('assembly-demo',v1));
  assert(isAssemblySnapshot('assembly-demo',v2));
});

test('run IDs are fresh UUID-backed values and receipts freeze the exact observation',()=>{
  const first=newRunId();
  const second=newRunId();
  assert.match(first,/^run-[0-9a-f-]{36}$/);
  assert.notEqual(first,second);
  const run=assemble(first,'v2',undefined,undefined,'2026-11-25T09:30:00.000Z');
  const receipt=receiptForRun(run);
  assert.deepEqual(receipt,{
    schemaVersion:1,
    kind:'assembly-simulation',
    provenance:'self-reported-workbench-observation',
    capturedAt:'2026-11-25T09:30:00.000Z',
    runId:first,
    snapshotId:'v2',
    core:[[0,0]],
    installed:{id:'B',cells:[[1,0],[2,0]]},
    occupied:[[0,0],[1,0],[2,0]],
    observations:[
      {candidate:{id:'A',cells:[[0,0],[1,0]]},result:'overlap',overlaps:[[0,0]]},
      {candidate:{id:'B',cells:[[1,0],[2,0]]},result:'placed',overlaps:[]},
    ],
  });
});
