import assert from 'node:assert/strict';
import test from 'node:test';

import { detailMarkup, detailView } from '../src/inspector.ts';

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
