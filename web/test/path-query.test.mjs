import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPathQuery,loadPath,pathGraph,sameEdge} from '../src/path-query.ts';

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

test('a deserialized path matches only the directed declared calls edge',()=>{
  const edges=[{from,to,type:'calls'}, {from,to,type:'calls',inferred:true},
    {from,to,type:'dependsOn'}, {from:to,to:from,type:'calls'}];
  const returned=JSON.parse(JSON.stringify({...result,edges:[{from,to,type:'calls',inferred:false}]}));
  const graph=pathGraph({...version,edges},from,'all',returned);
  assert.deepEqual(edges.filter(edge=>graph.pathEdges.some(path=>sameEdge(edge,path))),[edges[0]]);
  assert.notEqual(graph.pathEdges[0],returned.edges[0]);
});
