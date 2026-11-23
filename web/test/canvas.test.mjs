import test from 'node:test';
import assert from 'node:assert/strict';
import { explicitNodeLinks, resolveCanvasIntent } from '../src/canvas.ts';

const node = (id) => ({ id, label: id, kind: id === 'a' || id === 'z' ? 'evidence' : 'target' });
const edge = (from, to, type) => ({ from, to, type });

test('canvas intent respects the selected tool and only runs runnable Use targets', () => {
  for (const runnable of [false, true]) {
    assert.equal(resolveCanvasIntent('select', runnable), 'select');
    assert.equal(resolveCanvasIntent('mark', runnable), 'mark');
    assert.equal(resolveCanvasIntent('use', runnable), runnable ? 'run' : 'select');
    assert.equal(resolveCanvasIntent('hand', runnable), 'pan');
  }
});

test('explicit links preserve actual direction, relation and snapshot, with no recursive inference', () => {
  const v1 = {
    id: 'v1', label: 'Draft', nodes: ['focus', 'z', 'a', 'indirect'].map(node),
    edges: [
      edge('focus', 'z', 'dependsOn'),
      edge('z', 'indirect', 'calls'),
      edge('z', 'focus', 'affects'),
      edge('focus', 'a', 'documentedBy'),
      edge('focus', 'a', 'dependsOn'),
      edge('a', 'focus', 'derivedFrom'),
      edge('focus', 'a', 'documentedBy'),
      edge('missing', 'focus', 'calls'),
    ],
  };
  const v2 = {
    id: 'v2', label: 'Revised', nodes: ['focus', 'z'].map(node),
    edges: [edge('focus', 'z', 'supportedBy')],
  };
  assert.deepEqual(explicitNodeLinks(v1, 'focus'), {
    incoming: [edge('a', 'focus', 'derivedFrom'), edge('z', 'focus', 'affects')],
    outgoing: [edge('focus', 'a', 'dependsOn'), edge('focus', 'a', 'documentedBy'), edge('focus', 'z', 'dependsOn')],
  });
  assert.deepEqual(explicitNodeLinks(v2, 'focus'), {
    incoming: [],
    outgoing: [edge('focus', 'z', 'supportedBy')],
  });
  assert.deepEqual(explicitNodeLinks(v1, 'missing'), { incoming: [], outgoing: [] });
  assert.equal(v1.edges.length, 8);
});

test('an explicit self-loop is present once in each direction', () => {
  const loop = edge('focus', 'focus', 'dependsOn');
  const version = { id: 'v1', label: 'Check', nodes: [node('focus')], edges: [loop, loop] };
  assert.deepEqual(explicitNodeLinks(version, 'focus'), { incoming: [loop], outgoing: [loop] });
});
