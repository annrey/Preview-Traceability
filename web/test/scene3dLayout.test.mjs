import assert from 'node:assert/strict';
import test from 'node:test';
import { computeSceneLayout, edgeLineStyle, PLANE_SPECS } from '../src/scene3dLayout.ts';

test('places Surface in front (+Z), Logic in middle (0), and Evidence in back (-Z)', () => {
  const nodes = [
    { id: 't1', kind: 'target', label: 'Hero CTA' },
    { id: 's1', kind: 'service', label: 'Placement Service' },
    { id: 'e1', kind: 'evidence', label: 'Review Note' },
  ];
  const layout = computeSceneLayout(nodes, []);
  const byId = new Map(layout.nodes.map(n => [n.id, n]));

  assert.equal(byId.get('t1').planeIndex, 0);
  assert.equal(byId.get('s1').planeIndex, 1);
  assert.equal(byId.get('e1').planeIndex, 2);
  assert.ok(byId.get('t1').position.z > byId.get('s1').position.z);
  assert.ok(byId.get('s1').position.z > byId.get('e1').position.z);
  assert.equal(byId.get('t1').position.z, PLANE_SPECS[0].z);
  assert.equal(byId.get('e1').position.z, PLANE_SPECS[2].z);
});

test('packs dense planes into a bounded multi-column grid instead of a single strip', () => {
  const nodes = Array.from({ length: 12 }, (_, i) => ({
    id: `svc:${i}`,
    kind: 'service',
    label: `Service ${i}`,
  }));
  const layout = computeSceneLayout(nodes, []);
  const xs = new Set(layout.nodes.map(n => n.position.x.toFixed(2)));
  const ys = new Set(layout.nodes.map(n => n.position.y.toFixed(2)));

  assert.equal(xs.size, 4);
  assert.equal(ys.size, 3);
});

test('separates bidirectional cycles and parallel multi-edges into distinct lanes', () => {
  const nodes = [
    { id: 'a', kind: 'service', label: 'Alpha' },
    { id: 'b', kind: 'data', label: 'Beta' },
  ];
  const edges = [
    { from: 'a', to: 'b', type: 'calls' },
    { from: 'b', to: 'a', type: 'dependsOn' },
  ];
  const layout = computeSceneLayout(nodes, edges);
  assert.equal(layout.edges.length, 2);
  assert.equal(layout.edges[0].laneCount, 2);
  assert.equal(layout.edges[1].laneCount, 2);
  assert.notEqual(layout.edges[0].laneIndex, layout.edges[1].laneIndex);

  const midpoint = e => ({
    x: (e.start.x + 3 * e.c1.x + 3 * e.c2.x + e.end.x) / 8,
    y: (e.start.y + 3 * e.c1.y + 3 * e.c2.y + e.end.y) / 8,
    z: (e.start.z + 3 * e.c1.z + 3 * e.c2.z + e.end.z) / 8,
  });
  const m0 = midpoint(layout.edges[0]);
  const m1 = midpoint(layout.edges[1]);
  const distBetweenMidpoints = Math.hypot(m0.x - m1.x, m0.y - m1.y, m0.z - m1.z);
  assert.ok(distBetweenMidpoints > 0.3, 'bidirectional edge midpoints should not overlap');
});

test('routes self-loops cleanly off the card and classifies edge line styles by semantics', () => {
  const nodes = [
    { id: 's1', kind: 'service', label: 'Recursive Solver' },
    { id: 'e1', kind: 'evidence', label: 'Audit Record' },
  ];
  const edges = [
    { from: 's1', to: 's1', type: 'calls' },
    { from: 's1', to: 'e1', type: 'documentedBy' },
    { from: 's1', to: 'e1', type: 'customLink' },
  ];
  const layout = computeSceneLayout(nodes, edges);

  assert.equal(layout.edges[0].selfLoop, true);
  assert.notEqual(layout.edges[0].c1.x, layout.edges[0].start.x);
  assert.equal(edgeLineStyle(edges[0]), 'solid');
  assert.equal(edgeLineStyle(edges[1]), 'dashed');
  assert.equal(edgeLineStyle(edges[2]), 'dotted');
});
