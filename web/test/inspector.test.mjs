import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { detailMarkup, detailView, linksMarkup } from '../src/inspector.ts';

const target = { id: 'target:start', label: 'Start', kind: 'target' };
const evidenceWithCheck = (observed) => ({
  id: 'evidence:cli', label: 'CLI check', kind: 'evidence',
  check: { revision: 'v2', method: 'cli', expected: 'x', observed },
});

function version(nodes) {
  return {
    id: 'v2', label: 'After', nodes,
    edges: [{ from: 'target:start', to: 'evidence:cli', type: 'supportedBy' }],
  };
}

test('an unrun check does not close the evidence gap; a run check does', () => {
  const unrun = detailView(version([target, evidenceWithCheck('')]), 'target:start');
  assert.equal(unrun.missing, true, 'blank observed keeps the evidence gap open');
  const blank = detailView(version([target, evidenceWithCheck('   ')]), 'target:start');
  assert.equal(blank.missing, true, 'whitespace observed is still unrun');
  const run = detailView(version([target, evidenceWithCheck('x as expected')]), 'target:start');
  assert.equal(run.missing, false, 'an observed result counts as evidence content');
});

test('detailMarkup distinguishes not-run from no-check-recorded', () => {
  const btn = () => '';
  const pin = () => false;
  const unrun = detailView(version([target, evidenceWithCheck('')]), 'target:start');
  const html = detailMarkup(unrun, btn, pin);
  assert(html.includes('Not run'), 'blank observed renders as Not run');
  const noCheckNode = { id: 'evidence:cli', label: 'CLI check', kind: 'evidence' };
  const noCheck = detailView(version([target, noCheckNode]), 'target:start');
  const html2 = detailMarkup(noCheck, btn, pin);
  assert(html2.includes('No verification check recorded.'), 'missing check renders its own label');
  assert(!html2.includes('Not run'), 'missing check is never Not run');
});

const demo = JSON.parse(readFileSync(new URL('../../examples/demo.bundle.json', import.meta.url), 'utf8'));
const traced = demo.versions.find(version => version.id === 'v2');
const proof = 'An unresolved, inferred, or stale link is not proof.';

test('an unresolved link is not proof and its stored note stays visible', () => {
  const view = detailView(traced, 'target:flow-review');
  const overview = detailMarkup(view, () => '', () => false);
  assert.match(overview, /Supporting records available/);
  assert.ok(overview.includes(proof), overview);
  const links = linksMarkup(view);
  assert.match(links, /derivedFrom · unresolved/);
  assert.ok(links.includes('Importer-derived link; the placement decision has not been reviewed yet.'), links);
  assert.ok(links.includes(proof), links);
  assert.doesNotMatch(links, /derivedFrom · confirmed/);
  const edge = traced.edges.find(item => item.from === 'target:flow-review' && item.type === 'derivedFrom');
  assert.equal(edge.confirmation.state, 'unresolved');
  assert.equal(edge.inferred, true);
});

test('a declared or confirmed object does not gain the unconfirmed-link warning', () => {
  const view = detailView(traced, 'component:assembly-panel');
  const overview = detailMarkup(view, () => '', () => false);
  const links = linksMarkup(view);
  assert.equal(overview.includes(proof), false);
  assert.equal(links.includes(proof), false);
  assert.equal(links.includes('Importer-derived'), false);
  assert.match(links, /calls · confirmed/);
});

test('an inferred link with no stored note is not proof and invents no note', () => {
  const version = {
    id: 'v', label: 'V',
    nodes: [
      { id: 'a', label: 'Alpha', kind: 'target' },
      { id: 'b', label: 'Beta', kind: 'decision' },
      { id: 'e', label: 'Record', kind: 'evidence', content: 'recorded' },
    ],
    edges: [
      { from: 'a', to: 'b', type: 'derivedFrom', inferred: true },
      { from: 'a', to: 'e', type: 'supportedBy' },
    ],
  };
  const view = detailView(version, 'a');
  const links = linksMarkup(view);
  assert.match(links, /derivedFrom · inferred/);
  assert.doesNotMatch(links, /derivedFrom · confirmed/);
  assert.equal(links.includes('link-note'), false);
  assert.ok(detailMarkup(view, () => '', () => false).includes(proof));
  assert.equal(version.edges[0].confirmation, undefined);
});
