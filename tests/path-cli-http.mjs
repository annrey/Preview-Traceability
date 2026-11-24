// Run after `cargo build --locked`: node tests/path-cli-http.mjs
import {spawn,execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathGraph,sameEdge} from '../web/src/path-query.ts';

const binary='target/debug/preview-provenance', bundle='examples/captured-orders.bundle.json';
const server=spawn(binary,['serve',bundle],{env:{...process.env,PORT:'0'}});
try {
  const url=await new Promise((resolve,reject)=>{
    let text='';
    const timer=setTimeout(()=>reject(new Error('Server did not start')),10000);
    server.once('error',reject); server.once('exit',code=>reject(new Error('Server exited: '+code)));
    server.stdout.on('data',chunk=>{text+=chunk;const match=text.match(/Preview available at (http:\/\/\S+)/);if(match){clearTimeout(timer);resolve(match[1]);}});
  });
  for(const [from,to] of [['target:review-draft','service:review-draft'],['target:review-ready','service:review-ready'],['target:review-draft','service:review-ready']]) {
    const args=['path',bundle,'captured-orders-v1',from,to];
    const cli=JSON.parse(execFileSync(binary,args,{encoding:'utf8'}));
    const response=await fetch(url+'/api/path?'+new URLSearchParams({snapshot:'captured-orders-v1',from,to}));
    assert.equal(response.status,200);
    const actual=await response.json();
    assert.deepEqual(actual,cli);
    assert.equal(cli.status,from.endsWith('draft')&&to.endsWith('ready')?'no_path':'found');
    if(cli.status==='found') {
      const version=JSON.parse(readFileSync(bundle,'utf8')).versions[0];
      const edges=[{from,to,type:'calls'}, {from,to,type:'calls',inferred:true}, {from,to,type:'dependsOn'}, {from:to,to:from,type:'calls'}];
      const graph=pathGraph({...version,edges},from,'all',actual);
      assert.deepEqual([...graph.pathNodes],[from,to]);
      assert.deepEqual(edges.filter(e=>graph.pathEdges.some(path=>sameEdge(e,path))),[edges[0]]);
      assert.notEqual(graph.pathEdges[0],actual.edges[0]);
    }
  }
  const bad=await fetch(url+'/api/path?'+new URLSearchParams({snapshot:'wrong',from:'target:review-draft',to:'service:review-draft'}));
  assert.equal(bad.status,404);assert.equal((await bad.json()).error.code,'snapshot_not_found');
  console.log('CLI and HTTP path JSON match for both Review calls and no-path; unknown snapshot rejected.');
} finally {server.kill();}
