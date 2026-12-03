import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewWalkthrough } from '../src/review-walkthrough.ts';

const anchor = {snapshotId:'new', objectId:'target:gap'};
const node = {id:anchor.objectId,kind:'target',label:'Contact region'};
const check = {revision:'new',method:'browser',expected:'no visible gap',observed:'pass'};
const logic = {id:'logic',kind:'component',label:'Landing alignment',codeLinks:[{path:'src/landing.rs',symbol:'align',revision:'new'}]};
const candidate = {id:'candidate',kind:'component',label:'Collision',codeLinks:[{path:'untrusted.rs',symbol:'guess'}]};
const other = {id:'other',kind:'component',label:'Unrelated',codeLinks:[{path:'other.rs',symbol:'other'}]};
const edges = [
  {from:node.id,to:logic.id,type:'dependsOn'},
  {from:node.id,to:candidate.id,type:'dependsOn',inferred:true},
  {from:other.id,to:logic.id,type:'calls'},
];
function project(nodes=[node,logic,candidate,other], afterNode=node) {
  return reviewWalkthrough({
    after:{anchor,node:afterNode,version:{id:'new',label:'New',nodes,edges}},
  });
}

test('bounded region reading keeps declared anchors and inference separate', () => {
  const p=project();
  assert.deepEqual(p.relations.map(x=>[x.label,x.state,x.anchors]),[
    ['Landing alignment','declared',['src/landing.rs :: align (new)']],
    ['Collision','inferred',[]],
  ]);
  assert.equal(p.retest,'missing');
});

test('self-reported passing text is still not a verified retest and missing selection is not substituted', () => {
  assert.equal(project([node,logic], {...node,check}).retest,'declared-only');
  assert.equal(project([node,logic], {...node,check:{...check,observed:''}}).retest,'missing');
  const absent=reviewWalkthrough({after:{anchor,version:{id:'new',label:'New',nodes:[other],edges}}});
  assert.equal(absent.retest,'missing-counterpart');
  assert.deepEqual(absent.relations,[]);
});

test('ambiguous endpoints are not linked and inferred-only checks do not count', () => {
  assert.deepEqual(project([node,logic,{...logic},candidate]).relations.map(r=>r.label),['Collision']);
  const p=reviewWalkthrough({after:{anchor,node,version:{id:'new',label:'New',nodes:[node,{id:'result',kind:'evidence',label:'Result',check}],edges:[
    {from:node.id,to:'result',type:'supportedBy',inferred:true}
  ]}}});
  assert.equal(p.retest,'missing');
});
