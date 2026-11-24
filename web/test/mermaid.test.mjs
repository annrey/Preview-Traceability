import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mermaidTargetIndex} from '../src/mermaid.ts';

const labels=['Auto-assemble','Confirm placement'];

test('binds by the declaration index inside Mermaid internal ids',()=>{
  assert.equal(mermaidTargetIndex('flowchart-n0-5',null,labels),0);
  assert.equal(mermaidTargetIndex('flowchart-n1-6','',labels),1);
});

test('falls back to the rendered label when the id format changes',()=>{
  assert.equal(mermaidTargetIndex('mynode-abc123','Confirm placement',labels),1);
  assert.equal(mermaidTargetIndex('g123','Auto-assemble',labels),0);
});

test('out-of-range indices and non-target nodes stay unbound',()=>{
  assert.equal(mermaidTargetIndex('flowchart-n9-6',null,labels),null);
  assert.equal(mermaidTargetIndex('flowchart-confirm-3','Confirm placement · Demo step',labels),null);
  assert.equal(mermaidTargetIndex('flowchart-n0-6',null,[]),null);
});

test('label fallback tolerates padded captions and refuses ambiguous labels',()=>{
  assert.equal(mermaidTargetIndex('node-x','Auto-assemble',[' Auto-assemble ','x']),0);
  assert.equal(mermaidTargetIndex('node-x','Same',['Same','Same','Other']),null);
  assert.equal(mermaidTargetIndex('node-x','Other',['Same','Same','Other']),2);
});
