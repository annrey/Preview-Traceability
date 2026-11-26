import assert from 'node:assert/strict';
import test from 'node:test';

import { loadFinding, saveFinding } from '../src/finding-store.ts';

const findingJson = JSON.stringify({
  schemaVersion: 1,
  anchor: { snapshotId: 'v2', objectId: 'target:start-control' },
  title: 't', reproduction: 'r', expected: 'e', actual: 'a',
}, null, 2) + '\n';

async function deriveId(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function mockFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; }
}

test('an acknowledgement carrying a different id is not accepted as saved', async () => {
  const id = await deriveId(findingJson);
  const restore = mockFetch(async (url, init) => {
    if (init?.method === 'POST') {
      return new Response(JSON.stringify({ status: 'saved', findingId: 'f'.repeat(64), bundleDigest: 'x', scope: '' }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
  try {
    const outcome = await saveFinding(findingJson);
    assert.notEqual(outcome.kind, 'saved', 'wrong-id acknowledgement must not close the write');
  } finally { restore(); }
});

test('a correct acknowledgement is accepted', async () => {
  const id = await deriveId(findingJson);
  const restore = mockFetch(async (url, init) => {
    if (init?.method === 'POST') {
      return new Response(JSON.stringify({ status: 'saved', findingId: id, bundleDigest: 'b', scope: 's' }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
  try {
    const outcome = await saveFinding(findingJson);
    assert.equal(outcome.kind, 'saved');
    assert.equal(outcome.findingId, id);
  } finally { restore(); }
});

test('a lost acknowledgement recovers only through a valid stored envelope', async () => {
  const id = await deriveId(findingJson);
  // POST fails at network level; probe returns 200 with unrelated body.
  const restore = mockFetch(async (url, init) => {
    if (init?.method === 'POST') throw new Error('network down');
    return new Response(JSON.stringify({ hello: 'world' }), { status: 200 });
  });
  try {
    const outcome = await saveFinding(findingJson);
    assert.equal(outcome.kind, 'uncertain', 'a 200 with a non-finding body stays uncertain');
  } finally { restore(); }

  const restore2 = mockFetch(async (url, init) => {
    if (init?.method === 'POST') throw new Error('network down');
    return new Response(JSON.stringify({ meta: { findingId: id }, finding: { schemaVersion: 1, anchor: { snapshotId: 'v2', objectId: 'target:start-control' } } }), { status: 200 });
  });
  try {
    const outcome = await saveFinding(findingJson);
    assert.equal(outcome.kind, 'saved', 'a valid envelope for the same id settles the write');
  } finally { restore2(); }
});

test('loading a finding can explicitly request a stored later reproduction', async () => {
  const urls=[];
  const restore = mockFetch(async (url) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ meta:{findingId:'a'.repeat(64)}, finding:{anchor:{}} }), { status:200 });
  });
  try {
    await loadFinding('a'.repeat(64),'b'.repeat(64));
    assert.equal(urls[0],`/api/findings/${'a'.repeat(64)}?reproduction=${'b'.repeat(64)}`);
  } finally { restore(); }
});
