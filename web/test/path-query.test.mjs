import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPathQuery,loadPath,pathGraph,sameEdge} from '../src/path-query.ts';
import {pathStatusMarkup} from '../src/views/path-copy.ts';

const version=JSON.parse(readFileSync(new URL('../../examples/captured-orders.bundle.json',import.meta.url))).versions[0];
const from='target:review-draft', to='service:review-draft';
const result={schemaVersion:1,snapshotId:version.id,fromId:from,toId:to,maxHops:1,relation:'calls',status:'found',nodes:version.nodes.filter(n=>n.id===from||n.id===to),edges:[version.edges.find(e=>e.from===from)],gaps:[]};

test('shared renderer input preserves exact API node and edge identities across filters',()=>{
  const logic=pathGraph(version,from,'logic',result), space=pathGraph(version,from,'evidence',result);
  assert.deepEqual([...logic.pathNodes],[from,to]);
  assert.deepEqual([...space.pathNodes],[from,to]);
  assert.deepEqual(logic.pathEdges, result.edges);
  assert.deepEqual(space.pathEdges, result.edges);
  assert(space.nodes.some(n=>n.id===to));
  assert(space.edges.some(e=>sameEdge(e,result.edges[0])));
  assert.equal(pathGraph({...version,id:'another'},from,'logic',result).pathEdges.length,0);
  assert.equal(pathGraph(version,to,'logic',result).pathEdges.length,0);
});

test('rejects inferred or mismatched server paths',async()=>{
  const previous=globalThis.fetch;
  try {
    globalThis.fetch=async()=>new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
    assert.deepEqual(await loadPath(version.id,from,to,new AbortController().signal),result);
    globalThis.fetch=async()=>new Response(JSON.stringify({...result,edges:[{...result.edges[0],inferred:true}]}),{headers:{'Content-Type':'application/json'}});
    await assert.rejects(loadPath(version.id,from,to,new AbortController().signal));
    await assert.rejects(loadPath('other',from,to,new AbortController().signal));
  } finally {globalThis.fetch=previous;}
});

test('path lookup sends the selected bundle digest',async()=>{
  const previous=globalThis.fetch;
  try {
    const calls=[];
    globalThis.fetch=async(url)=>{calls.push(url);return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});};
    const digest='c'.repeat(64);
    await loadPath(version.id,from,to,new AbortController().signal,digest);
    assert.equal(new URL(calls[0],'http://localhost').searchParams.get('bundle'),digest);
  } finally {globalThis.fetch=previous;}
});

test('a slow response still reaches the consumer; stale submissions are dropped',async()=>{
  const applied=[];
  let resolveFirst;
  const first=new Promise(r=>{resolveFirst=r;});
  let calls=0;
  const query=createPathQuery((snapshot,f,to)=>{
    calls++;
    return calls===1?first:Promise.resolve({...result,toId:to});
  },r=>applied.push(r));
  const pending=query.submit(version.id,from,'target:later');
  const winner=query.submit(version.id,from,to);
  resolveFirst(result);
  await pending; await winner;
  assert.deepEqual(applied.map(r=>r.toId),[to]);
});

test('invalidate drops an in-flight result before it reaches the consumer',async()=>{
  const applied=[];
  let resolve;
  const deferred=new Promise(r=>{resolve=r;});
  const query=createPathQuery(()=>deferred,r=>applied.push(r));
  const done=query.submit(version.id,from,to);
  query.invalidate();
  resolve(result);
  await done;
  assert.equal(applied.length,0);
});

test('a stale failure after newer success is abort-shaped and does not reach the consumer',async()=>{
  const applied=[];
  let rejectFirst,calls=0;
  const first=new Promise((resolve,reject)=>{rejectFirst=reject;});
  const query=createPathQuery((snapshot,fromId,toId)=>{
    calls++;
    return calls===1?first:Promise.resolve({...result,toId});
  },r=>applied.push(r));
  const stale=query.submit(version.id,from,'target:later');
  const current=query.submit(version.id,from,to);
  await current;
  const failure=new Error('old lookup failed');
  const expectation=assert.rejects(stale,error=>{
    assert.equal(error.name,'AbortError');
    assert.equal(error.cause,failure);
    return true;
  });
  rejectFirst(failure);
  await expectation;
  assert.deepEqual(applied.map(r=>r.toId),[to]);
});

test('a stale failure after invalidate is abort-shaped and does not reach the consumer',async()=>{
  const applied=[];
  let reject;
  const deferred=new Promise((resolve,rejectPromise)=>{reject=rejectPromise;});
  const query=createPathQuery(()=>deferred,r=>applied.push(r));
  const pending=query.submit(version.id,from,to);
  query.invalidate();
  const failure=new Error('obsolete lookup failed');
  const expectation=assert.rejects(pending,error=>{
    assert.equal(error.name,'AbortError');
    assert.equal(error.cause,failure);
    return true;
  });
  reject(failure);
  await expectation;
  assert.equal(applied.length,0);
});

test('a current failure remains the original error',async()=>{
  const failure=new Error('current lookup failed');
  const query=createPathQuery(()=>Promise.reject(failure),()=>{});
  await assert.rejects(query.submit(version.id,from,to),error=>error===failure);
});

const demo=JSON.parse(readFileSync(new URL('../../examples/demo.bundle.json',import.meta.url))).versions.find(item=>item.id==='v2');

test('a found path names the designer caption and says evidence was not assessed',()=>{
  const result={
    schemaVersion:1,snapshotId:'v2',fromId:'component:assembly-panel',toId:'service:placement',maxHops:1,relation:'calls',status:'found',
    nodes:[
      {id:'component:assembly-panel',label:'Assembly Panel',kind:'component',source:'web/src/main.ts :: renderAssembly'},
      {id:'service:placement',label:'Placement Service',kind:'service',codeLinks:[{path:'web/src/assembly.ts',symbol:'assemble'}]},
    ],
    edges:[{from:'component:assembly-panel',to:'service:placement',type:'calls',confirmation:{state:'confirmed'}}],
    gaps:[{kind:'supporting_evidence_not_assessed'},{nodeId:'component:assembly-panel',kind:'source_not_provided'}],
  };
  const html=pathStatusMarkup(demo,'component:assembly-panel',result);
  assert.match(html,/Assembly Panel/);
  assert.match(html,/Placement Service/);
  assert.match(html,/component:assembly-panel/);
  assert.match(html,/service:placement/);
  assert.match(html,/Supporting evidence was not assessed\./);
  assert.equal(html.includes('supporting_evidence_not_assessed'),false);
  assert.equal(result.gaps[0].kind,'supporting_evidence_not_assessed');
  assert.match(html,/No source is recorded\./);
  assert.equal(html.includes('source_not_provided'),false);
});

test('a missing object still keeps its stable id, and a no-path result does not invent a call',()=>{
  const html=pathStatusMarkup(demo,'component:assembly-panel',{
    schemaVersion:1,snapshotId:'v2',fromId:'component:assembly-panel',toId:'missing-object',maxHops:1,relation:'calls',status:'no_path',
    nodes:[],edges:[],gaps:[],
  });
  assert.match(html,/No direct call found/);
  assert.match(html,/Assembly Panel/);
  assert.match(html,/component:assembly-panel/);
  assert.match(html,/missing-object/);
  assert.equal(html.includes('supporting_evidence_not_assessed'),false);
  assert.doesNotMatch(html,/→ calls →/);
});

test('a deserialized path matches only the directed declared calls edge',()=>{
  const edges=[{from,to,type:'calls'}, {from,to,type:'calls',inferred:true},
    {from,to,type:'dependsOn'}, {from:to,to:from,type:'calls'}];
  const returned=JSON.parse(JSON.stringify({...result,edges:[{from,to,type:'calls',inferred:false}]}));
  const graph=pathGraph({...version,edges},from,'all',returned);
  assert.deepEqual(edges.filter(edge=>graph.pathEdges.some(path=>sameEdge(edge,path))),[edges[0]]);
  assert.notEqual(graph.pathEdges[0],returned.edges[0]);
});

test('multihop rendering preserves intermediates and rejects a disconnected response', async () => {
  const prior = globalThis.fetch;
  const intermediate = {id:'service:router',label:'Router',kind:'service'};
  const [start, end] = [result.nodes.find(n => n.id === from), result.nodes.find(n => n.id === to)];
  const a = {from,to:intermediate.id,type:'calls',note:'Recorded route'};
  const b = {from:intermediate.id,to,type:'calls'};
  const multihop = {...result,maxHops:4,nodes:[start,intermediate,end],edges:[a,b]};
  const fixture = {...version,nodes:[...version.nodes,intermediate],edges:[a,b]};
  try {
    globalThis.fetch = async url => {
      assert.match(url, /maxHops=4/);
      return new Response(JSON.stringify(multihop),{headers:{'Content-Type':'application/json'}});
    };
    assert.deepEqual(await loadPath(version.id,from,to,new AbortController().signal,undefined,4),multihop);
    assert.deepEqual([...pathGraph(fixture,from,'evidence',multihop).pathNodes],[from,intermediate.id,to]);
    assert.match(pathStatusMarkup(fixture,from,multihop),/Recorded route/);
    assert.match(pathStatusMarkup(fixture,from,{...multihop,status:'no_path'}),/Longer paths were not checked/);
    globalThis.fetch = async () => new Response(JSON.stringify({...multihop,edges:[a,{...b,from}]}),{headers:{'Content-Type':'application/json'}});
    await assert.rejects(loadPath(version.id,from,to,new AbortController().signal,undefined,4));
    assert.equal(pathGraph({...fixture,edges:[a]},from,'all',multihop).pathNodes.size,0);
  } finally { globalThis.fetch = prior; }
});
