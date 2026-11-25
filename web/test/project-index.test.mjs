import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadProjectIndex} from '../src/project-index.ts';

const endpoint=(t, reply)=>t.mock.method(globalThis,'fetch',reply);
const signal=()=>new AbortController().signal;
const index={schemaVersion:1,snapshotId:'order v2',query:'review & submit',total:51,
  items:[{id:'target:review',label:'Review',kind:'target',source:'synthetic notes'}]};

test('search sends the selected snapshot, query, and abort signal, preserving server total',async t=>{
  const request=signal();
  const fetch=endpoint(t,async()=>Response.json(index));
  const digest='a'.repeat(64);
  assert.deepEqual(await loadProjectIndex(index.snapshotId,index.query,request,digest),index);
  const [url,options]=fetch.mock.calls[0].arguments;
  const params=new URL(url,'http://localhost').searchParams;
  assert.equal(params.get('snapshot'),index.snapshotId);
  assert.equal(params.get('q'),index.query);
  assert.equal(params.get('bundle'),'a'.repeat(64));
  assert.equal(options.signal,request);
  assert.equal(fetch.mock.callCount(),1);
});

test('empty query requests the overview without a q parameter',async t=>{
  const overview={...index,query:'',total:0,items:[]};
  const fetch=endpoint(t,async()=>Response.json(overview));
  assert.deepEqual(await loadProjectIndex(overview.snapshotId,'',signal()),overview);
  assert.equal(new URL(fetch.mock.calls[0].arguments[0],'http://localhost').searchParams.has('q'),false);
});

test('standalone dev responds with a Rust requirement, never substituted results',async t=>{
  const fetch=endpoint(t,async()=>new Response('<!doctype html>',{headers:{'Content-Type':'text/html'}}));
  await assert.rejects(loadProjectIndex('v2','',signal()),/requires the local Rust server/);
  assert.equal(fetch.mock.callCount(),1);
});

test('structured errors stay visible, invalid response and wrong snapshot do not render',async t=>{
  const fetch=endpoint(t,async()=>Response.json({error:{code:'invalid_query',message:'Query is too long.'}},{status:400}));
  await assert.rejects(loadProjectIndex('v2','oversize',signal()),/Query is too long/);
  fetch.mock.mockImplementation(async()=>Response.json(index));
  await assert.rejects(loadProjectIndex('v1','',signal()),/does not match this snapshot/);
  fetch.mock.mockImplementation(async()=>Response.json({...index,total:0}));
  await assert.rejects(loadProjectIndex(index.snapshotId,index.query,signal()),/does not match this snapshot/);
});

test('preserves optional context and distinct IDs for same-label results',async t=>{
  const nodes=[
    {id:'target:draft',label:'Review',kind:'target',contextLabel:'Queue draft'},
    {id:'target:ready',label:'Review',kind:'target',contextLabel:'Open ready order'}
  ];
  const result={...index,total:2,items:nodes};
  endpoint(t,async()=>Response.json(result));
  assert.deepEqual((await loadProjectIndex(result.snapshotId,result.query,signal())).items,nodes);
});
