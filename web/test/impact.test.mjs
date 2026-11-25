import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadImpact} from '../src/impact.ts';

const snapshotId='order v2';
const objectId='data:A+B';
const impact={schemaVersion:1,snapshotId,objectId,maxHops:3,total:54,
  items:[{id:'service:a',label:'Service A',kind:'service',hops:1},
    {id:'target:b',label:'Target B',kind:'target',hops:3}],
  candidates:[{id:'service:maybe',label:'Maybe',kind:'service',hops:1}],candidatesTotal:2};

test('sends exact anchor and keeps Rust ranking, distances, and total',async t=>{
  const {signal}=new AbortController();
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json(impact));
  const digest='b'.repeat(64);
  assert.deepEqual(await loadImpact(snapshotId,objectId,signal,digest),impact);
  const [url,options]=fetch.mock.calls[0].arguments;
  const parsed=new URL(url,'http://localhost');
  assert.equal(parsed.pathname,'/api/impact');
  assert.equal(parsed.searchParams.get('snapshot'),snapshotId);
  assert.equal(parsed.searchParams.get('object'),objectId);
  assert.equal(parsed.searchParams.get('bundle'),'b'.repeat(64));
  assert.equal(options.signal,signal);
  assert.equal(fetch.mock.callCount(),1);
});

test('empty impact remains an empty result, not a fallback',async t=>{
  const empty={...impact,total:0,items:[]};
  t.mock.method(globalThis,'fetch',async()=>Response.json(empty));
  assert.deepEqual(await loadImpact(snapshotId,objectId,new AbortController().signal),empty);
});

test('rejects wrong anchors, invalid hops and out-of-contract result limits',async t=>{
  const {signal}=new AbortController();
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json(impact));
  await assert.rejects(loadImpact('v1',objectId,signal),/does not match/);
  await assert.rejects(loadImpact(snapshotId,'data:other',signal),/does not match/);
  fetch.mock.mockImplementation(async()=>Response.json({...impact,items:[{...impact.items[0],hops:4}]}));
  await assert.rejects(loadImpact(snapshotId,objectId,signal),/does not match/);
  fetch.mock.mockImplementation(async()=>Response.json({...impact,maxHops:40}));
  await assert.rejects(loadImpact(snapshotId,objectId,signal),/does not match/);
  fetch.mock.mockImplementation(async()=>Response.json({...impact,items:Array(1025).fill(impact.items[0]),total:1025}));
  await assert.rejects(loadImpact(snapshotId,objectId,signal),/does not match/);
  fetch.mock.mockImplementation(async()=>Response.json({...impact,candidates:[{...impact.candidates[0],id:objectId}]}));
  await assert.rejects(loadImpact(snapshotId,objectId,signal),/does not match/);
  fetch.mock.mockImplementation(async()=>Response.json({...impact,candidatesTotal:0}));
  await assert.rejects(loadImpact(snapshotId,objectId,signal),/does not match/);
});

test('accepts results within the bounded contract beyond the previous literals',async t=>{
  const {signal}=new AbortController();
  const wide={...impact,maxHops:8,items:[...Array(60).fill(impact.items[0]),{...impact.items[1],hops:5}],total:61};
  t.mock.method(globalThis,'fetch',async()=>Response.json(wide));
  assert.deepEqual(await loadImpact(snapshotId,objectId,signal),wide);
});

test('a server without the candidate fields still parses, as an empty list',async t=>{
  const {signal}=new AbortController();
  const legacy={schemaVersion:1,snapshotId,objectId,maxHops:3,total:1,items:[impact.items[0]]};
  t.mock.method(globalThis,'fetch',async()=>Response.json(legacy));
  assert.deepEqual(await loadImpact(snapshotId,objectId,signal),{...legacy,candidates:[],candidatesTotal:0});
});

test('preserves structured errors and explicitly requires Rust for standalone Vite',async t=>{
  const {signal}=new AbortController();
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({error:{code:'unknown_object',message:'Object was not found.'}},{status:404}));
  await assert.rejects(loadImpact(snapshotId,objectId,signal),/Object was not found/);
  fetch.mock.mockImplementation(async()=>new Response('<!doctype html>',{headers:{'Content-Type':'text/html'}}));
  await assert.rejects(loadImpact(snapshotId,objectId,signal),/requires the local Rust server/);
  assert.equal(fetch.mock.callCount(),2);
});
