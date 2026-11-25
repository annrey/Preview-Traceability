import assert from 'node:assert/strict';
import {test} from 'node:test';
import {hitTestHotspots,hotspotPercent,readCapture} from '../src/capture.ts';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
const a={id:'target:submit',kind:'target',label:'Continue'};
const b={id:'target:cancel',kind:'target',label:'Continue'};
const nodes=[a,b,{id:'service:save',kind:'service',label:'Save'}];

function capture(width,height,hotspots=[]){
  // This test helper varies the IHDR to exercise client metadata checks, not PNG decoding.
  const bytes=Buffer.from(png,'base64');
  bytes.writeUInt32BE(width,16);
  bytes.writeUInt32BE(height,20);
  return {pngBase64:bytes.toString('base64'),width,height,hotspots};
}

test('preserves explicit IDs even when two hotspots have the same label, and scales capture pixels on both axes',()=>{
  const left={nodeId:a.id,x:20,y:30,width:80,height:30};
  const right={nodeId:b.id,x:220,y:60,width:80,height:30};
  const spec=capture(400,150,[left,right]);
  const result=readCapture(spec,nodes);
  assert.equal(result.imageSrc,'data:image/png;base64,'+spec.pngBase64);
  assert.deepEqual(result.hotspots,[left,right]);
  assert.deepEqual(hotspotPercent(result.hotspots[0],result),{left:5,top:20,width:20,height:20});
  assert.deepEqual(hotspotPercent(result.hotspots[1],result),{left:55,top:40,width:20,height:20});
});

test('rejects unknown and duplicate target IDs, non-targets, fractional and out-of-frame boxes',()=>{
  const box={nodeId:a.id,x:399,y:149,width:1,height:1};
  assert.ok(readCapture(capture(400,150,[box]),nodes));
  for(const bad of [{x:-1},{x:399.5},{x:400},{height:0},{width:2},{nodeId:'target:unknown'},{nodeId:'service:save'}])
    assert.equal(readCapture(capture(400,150,[{...box,...bad}]),nodes),undefined,JSON.stringify(bad));
  assert.equal(readCapture(capture(400,150,[box,{...box,x:200}]),nodes),undefined);
});

test('accepts only bounded Base64 PNG headers matching declared dimensions',()=>{
  const spec=capture(1,1);
  assert.ok(readCapture(spec,nodes));
  assert.equal(readCapture({...spec,height:2},nodes),undefined);
  assert.equal(readCapture(capture(4097,1),nodes),undefined);
  assert.equal(readCapture({...spec,hotspots:Array(1001).fill({})},nodes),undefined);
  for(const bad of ['https://example.com/test.png','+',png.slice(0,-1)+'\n','\" onerror=\"alert(1)',Buffer.alloc(64,0).toString('base64'),'A'.repeat(1_048_580)])
    assert.equal(readCapture({...spec,pngBase64:bad},nodes),undefined);
});

test('hit test returns every region containing the point, sorted by node ID regardless of rectangle order',()=>{
  const upper={nodeId:'target:review-draft',x:606,y:219,width:127,height:110};
  const lower={nodeId:'target:review-ready',x:606,y:300,width:127,height:80};
  const shared={x:620,y:310};
  assert.deepEqual(hitTestHotspots(shared.x,shared.y,[upper,lower]).map(b=>b.nodeId),
    ['target:review-draft','target:review-ready']);
  assert.deepEqual(hitTestHotspots(shared.x,shared.y,[lower,upper]).map(b=>b.nodeId),
    ['target:review-draft','target:review-ready']);
  assert.deepEqual(hitTestHotspots(620,230,[upper,lower]).map(b=>b.nodeId),['target:review-draft']);
  assert.deepEqual(hitTestHotspots(620,350,[upper,lower]).map(b=>b.nodeId),['target:review-ready']);
  assert.deepEqual(hitTestHotspots(10,10,[upper,lower]),[]);
});

test('hit test treats the left and top edges as inside and the right and bottom edges as outside',()=>{
  const box={nodeId:'target:only',x:100,y:100,width:50,height:50};
  assert.equal(hitTestHotspots(100,100,[box]).length,1);
  assert.equal(hitTestHotspots(149,149,[box]).length,1);
  assert.equal(hitTestHotspots(150,100,[box]).length,0);
  assert.equal(hitTestHotspots(100,150,[box]).length,0);
  assert.equal(hitTestHotspots(99,100,[box]).length,0);
});
