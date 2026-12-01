import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { anchorHint, candidates, diffVersions, edgeState, edgeStateLabel, hasLocator, isInferredEdge, isUnconfirmedEdge, nodeCaption, neighborhood, sourceLabel, trace } from '../src/graph.ts';

const demo = JSON.parse(readFileSync(new URL('../../examples/demo.bundle.json', import.meta.url), 'utf8'));
const version = demo.versions.find(({id}) => id === 'v2');
const cta = 'target:cta';
const action = 'action:validate-before-confirm';
const service = 'service:placement';

test('hover names a recorded anchor and does not invent one', () => {
  const recorded = anchorHint({ codeLinks: [{ path: 'src/launcher.ts', symbol: 'startInstance' }] });
  assert.equal(recorded, 'Recorded anchor, not a confirmed call: src/launcher.ts :: startInstance');
  assert.equal(anchorHint({ source: 'src/pricing.rs :: price' }), 'Recorded source label, not a confirmed call: src/pricing.rs :: price');
  assert.equal(anchorHint({}), 'No source anchor recorded');
  assert.equal(anchorHint({ codeLinks: [] }), 'No source anchor recorded');
  assert(!anchorHint({ codeLinks: [{ path: 'src/a.ts', symbol: 'open' }, { path: 'src/b.ts', symbol: 'close' }, { path: 'src/c.ts', symbol: 'wait' }, { path: 'src/d.ts', symbol: 'stop' }] }).includes('src/d.ts'));
});

test('logical dependencies do not pull in development evidence', () => {
  const logical = trace(version.edges, cta, 'logic');
  assert.deepEqual([...logical.keys()], [cta,'component:assembly-panel',service,'decision:placement','data:assembly-layout']);
  assert(!trace(version.edges, cta, 'evidence').has(action));
});

test('reverse trace only follows evidence, and retains non-target logical objects', () => {
  assert.deepEqual([...trace(version.edges, action, 'evidence', true).keys()].sort(), [action,service,'target:flow-review'].sort());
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

test('logic trace follows only declared or confirmed links; unconfirmed edges surface as candidates',()=>{
  const edges=[{from:'b',to:'x',type:'calls'},{from:'b',to:'y',type:'calls',inferred:true},
    {from:'b',to:'z',type:'calls',confirmation:{state:'confirmed'}},{from:'x',to:'w',type:'dependsOn'}];
  assert.deepEqual([...trace(edges,'b','logic').keys()],['b','x','z','w']);
  assert.deepEqual([...candidates(edges,new Map([['b',0]]),'logic')],['y']);
  assert.deepEqual([...candidates(edges,new Map([['b',0],['y',1]]),'logic')],[]);
  assert.deepEqual([...candidates(edges,new Map([['b',3]]),'logic')],[]);
});

test('source locators follow the shared rule used by index and path query',()=>{
  assert.equal(sourceLabel({source:' src/lib.rs '}),'src/lib.rs');
  assert.equal(sourceLabel({source:'  '}),undefined);
  assert.equal(sourceLabel({source:{file:'x'}}),undefined);
  assert.equal(sourceLabel({source:'a\nb'}),undefined);
  assert.equal(sourceLabel({source:'x'.repeat(257)}),undefined);
  assert.equal(hasLocator({}),false);
  assert.equal(hasLocator({codeLinks:[]}),false);
  assert.equal(hasLocator({codeLinks:[{path:'x',symbol:'y'}]}),true);
});

test('evidence trace excludes inferred links while retaining direct links',()=>{
  const edges=[{from:'a',to:'b',type:'supportedBy'}, {from:'b',to:'c',type:'recordedIn',inferred:true}, {from:'d',to:'a',type:'affects',inferred:true}];
  assert.deepEqual([...trace(edges,'a','evidence').keys()],['a','b']);
  assert.deepEqual([...trace(edges,'c','evidence',true).keys()],['c']);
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
  assert.equal(empty.added.length+empty.removed.length+empty.changed.length+empty.addedEdges.length+empty.removedEdges.length+empty.stateChangedEdges.length,0);
});

test('explicitly empty channels equal omitted channels in the version diff',()=>{
  const node=(id,extra={})=>({id,label:id,kind:'target',...extra});
  const before={id:'v1',label:'One',nodes:[node('a'),node('b',{codeLinks:[],pluginData:{}}),node('c',{codeLinks:[{path:'p',symbol:'s'}]}),node('d',{pluginData:{'adapter.id':'figma:one'}})],edges:[]};
  const after={id:'v2',label:'Two',nodes:[node('a',{codeLinks:[],pluginData:{}}),node('b'),node('c',{codeLinks:[{path:'q',symbol:'s'}]}),node('d',{pluginData:{'adapter.id':'figma:two'}})],edges:[]};
  const diff=diffVersions(before,after);
  assert.deepEqual(diff.changed,['c','d']);
});

test('edge identity is structured: ids containing the separator do not collide',()=>{
  const node=(id)=>({id,label:id,kind:'target'});
  const nodes=['a→b','c','a','b→c'].map(node);
  const diff=diffVersions(
    {id:'v1',label:'One',nodes,edges:[{from:'a→b',to:'c',type:'calls'}]},
    {id:'v2',label:'Two',nodes,edges:[{from:'a',to:'b→c',type:'calls'}]});
  assert.deepEqual(diff.addedEdges,[{from:'a',to:'b→c',type:'calls'}]);
  assert.deepEqual(diff.removedEdges,[{from:'a→b',to:'c',type:'calls'}]);
  assert.equal(diff.stateChangedEdges.length,0);
});

test('parallel links at one identity report adds and removes without a phantom state change',()=>{
  const nodes=['a','b'].map(id=>({id,label:id,kind:'target'}));
  const edge=(extra={})=>({from:'a',to:'b',type:'calls',...extra});
  const two=diffVersions(
    {id:'v1',label:'One',nodes,edges:[edge(),edge({inferred:true})]},
    {id:'v2',label:'Two',nodes,edges:[edge()]});
  assert.equal(two.addedEdges.length,0);
  assert.equal(two.stateChangedEdges.length,0);
  assert.deepEqual(two.removedEdges,[edge({inferred:true})]);
  const grown=diffVersions(
    {id:'v1',label:'One',nodes,edges:[edge()]},
    {id:'v2',label:'Two',nodes,edges:[edge(),edge({inferred:true})]});
  assert.equal(grown.removedEdges.length,0);
  assert.equal(grown.stateChangedEdges.length,0);
  assert.deepEqual(grown.addedEdges,[edge({inferred:true})]);
});

test('confirmation changes report as stateChangedEdges, not added+removed',()=>{
  const nodes=['a','b'].map(id=>({id,label:id,kind:'target'}));
  const edge=(extra={})=>({from:'a',to:'b',type:'calls',...extra});
  const diff=diffVersions(
    {id:'v1',label:'One',nodes,edges:[edge({inferred:true})]},
    {id:'v2',label:'Two',nodes,edges:[edge({inferred:true,confirmation:{state:'confirmed'}})]});
  assert.equal(diff.addedEdges.length,0);
  assert.equal(diff.removedEdges.length,0);
  assert.equal(diff.stateChangedEdges.length,1);
  assert.equal(edgeState(diff.stateChangedEdges[0].before),'inferred');
  assert.equal(edgeState(diff.stateChangedEdges[0].after),'confirmed');
});

test('a check-only change on an evidence node still counts as changed across versions', () => {
  const base = { id: 'evidence:one', label: 'Check', kind: 'evidence' };
  const v1 = { id: 'v1', label: 'v1', nodes: [base], edges: [] };
  const v2same = { id: 'v2', label: 'v2', nodes: [{ ...base, check: { revision: 'v1', method: 'cli', expected: 'e', observed: 'o' } }], edges: [] };
  const v2changed = { id: 'v2', label: 'v2', nodes: [{ ...base, check: { revision: 'v1', method: 'cli', expected: 'e', observed: 'different' } }], edges: [] };
  assert.deepEqual(diffVersions(v1, v2same).changed, ['evidence:one']);
  assert.deepEqual(diffVersions(v2same, v2changed).changed, ['evidence:one']);
  const v2identical = { id: 'v2', label: 'v2', nodes: [base], edges: [] };
  assert.deepEqual(diffVersions(v1, v2identical).changed, []);
});
