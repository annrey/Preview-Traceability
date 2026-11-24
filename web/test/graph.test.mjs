import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { diffVersions, edgeState, edgeStateLabel, isInferredEdge, isUnconfirmedEdge, nodeCaption, neighborhood, trace } from '../src/graph.ts';

const demo = JSON.parse(readFileSync(new URL('../../examples/demo.bundle.json', import.meta.url), 'utf8'));
const version = demo.versions.find(({id}) => id === 'v2');
const cta = 'target:cta';
const action = 'action:validate-before-confirm';
const service = 'service:placement';

test('logical dependencies do not pull in development evidence', () => {
  const logical = trace(version.edges, cta, 'logic');
  assert.deepEqual([...logical], [cta,'component:assembly-panel',service,'decision:placement','data:assembly-layout']);
  assert(!trace(version.edges, cta, 'evidence').has(action));
});

test('reverse trace only follows evidence, and retains non-target logical objects', () => {
  assert.deepEqual([...trace(version.edges, action, 'evidence', true)].sort(), [action,service,'target:flow-review'].sort());
  assert(trace(version.edges, action, 'evidence').has('session:assembly-revision'));
  assert(trace(version.edges, action, 'evidence').has('agent:implementation'));
});

test('focus neighborhood is bounded, direction-preserving, and filterable', () => {
  const logical = neighborhood(version, cta, 'logic');
  assert(logical.nodes.some(({id}) => id === service));
  assert(!logical.nodes.some(({id}) => id === 'data:assembly-layout'));
  assert(logical.limited);
  assert(logical.edges.every(({type}) => ['dependsOn','calls','readsFrom'].includes(type)));
  const proof = neighborhood(version, action, 'evidence', 2, 3, 1);
  assert.equal(proof.nodes.length,3);
  assert.equal(proof.edges.length,1);
  assert(proof.limited);
});

test('affects edges retain their recorded direction but normalize during traversal', () => {
  const edge = {from:'evidence:one',to:'target:one',type:'affects'};
  assert(trace([edge], edge.to, 'evidence').has(edge.from));
  assert(trace([edge], edge.from, 'evidence', true).has(edge.to));
  const graph = {nodes:[{id:edge.from},{id:edge.to}],edges:[edge]};
  assert.deepEqual(neighborhood(graph, edge.to, 'all').edges,[edge]);
});

test('optional context distinguishes equal labels without changing node identities or legacy labels',()=>{
  const draft={id:'target:draft',label:'Review',contextLabel:' Queue draft '};
  const ready={id:'target:ready',label:'Review',contextLabel:'Open ready order'};
  assert.equal(nodeCaption(draft),'Review · Queue draft');
  assert.equal(nodeCaption(ready),'Review · Open ready order');
  assert.equal(draft.label,'Review');
  assert.equal(draft.id,'target:draft');
  assert.equal(nodeCaption({label:'Review'}),'Review');
});

test('context must be a bounded single line of Unicode scalar values',()=>{
  const qualify=contextLabel=>nodeCaption({label:'Review',contextLabel});
  for(const raw of [null,{},' ','\tQueue','Queue\n','Queue\u2028draft','Queue\u2029draft','\ud800','\u{1F6F6}'.repeat(121)])
    assert.equal(qualify(raw),'Review');
  assert.equal(qualify('\u{1F6F6}'.repeat(120)),'Review · '+'\u{1F6F6}'.repeat(120));
});

test('inferred edges stay opt-in and never implied by relation type',()=>{
  assert.equal(isInferredEdge({from:'a',to:'b',type:'dependsOn'}),false);
  assert.equal(isInferredEdge({from:'a',to:'b',type:'affects'}),false);
  assert.equal(isInferredEdge({from:'a',to:'b',type:'affects',inferred:true}),true);
});

test('confirmation is the link lifecycle and overrides the inferred origin',()=>{
  const edge=(extra={})=>({from:'a',to:'b',type:'supportedBy',...extra});
  assert.equal(edgeState(edge()),'declared');
  assert.equal(edgeState(edge({inferred:true})),'inferred');
  assert.equal(edgeState(edge({inferred:true,confirmation:{state:'confirmed'}})),'confirmed');
  assert.equal(edgeState(edge({confirmation:{state:'unresolved'}})),'unresolved');
  assert.equal(edgeState(edge({confirmation:{state:'stale'}})),'stale');
  assert.equal(isUnconfirmedEdge(edge({inferred:true,confirmation:{state:'confirmed'}})),false);
  assert.equal(isUnconfirmedEdge(edge({confirmation:{state:'unresolved'}})),true);
  assert.equal(isUnconfirmedEdge(edge({confirmation:{state:'stale'}})),true);
  assert.equal(edgeStateLabel(edge()),'');
  assert.equal(edgeStateLabel(edge({confirmation:{state:'confirmed'}})),' · confirmed');
});

test('evidence trace excludes inferred links while retaining direct links',()=>{
  const edges=[{from:'a',to:'b',type:'supportedBy'}, {from:'b',to:'c',type:'recordedIn',inferred:true}, {from:'d',to:'a',type:'affects',inferred:true}];
  assert.deepEqual([...trace(edges,'a','evidence')],['a','b']);
  assert.deepEqual([...trace(edges,'c','evidence',true)],['c']);
});

test('version diff reports added, removed and changed objects by stable id',()=>{
  const node=(id,extra={})=>({id,label:id,kind:'target',...extra});
  const v1={id:'v1',label:'One',nodes:[node('a'),node('b'),node('c',{label:'Old C'})],edges:[{from:'a',to:'b',type:'calls'},{from:'b',to:'c',type:'calls'}]};
  const v2={id:'v2',label:'Two',nodes:[node('a'),node('c',{label:'New C'}),node('d')],edges:[{from:'a',to:'c',type:'calls'}]};
  const diff=diffVersions(v1,v2);
  assert.deepEqual(diff.added,['d']);
  assert.deepEqual(diff.removed,['b']);
  assert.deepEqual(diff.changed,['c']);
  assert.deepEqual(diff.addedEdges,[{from:'a',to:'c',type:'calls'}]);
  assert.deepEqual(diff.removedEdges,[{from:'a',to:'b',type:'calls'},{from:'b',to:'c',type:'calls'}]);
  const empty=diffVersions(v2,v2);
  assert.equal(empty.added.length+empty.removed.length+empty.changed.length+empty.addedEdges.length+empty.removedEdges.length,0);
});
