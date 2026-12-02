import assert from 'node:assert/strict';
import test from 'node:test';

import { adoptViewpointNote, boardGroup, layerQueryMatch, applyBoardEdit, parseBoard, taskFromNote, loadLocalBoard, saveLocalBoard, loadServerBoard, saveBoardEdit } from '../src/board.ts';

test('frontend and backend stay in different groups', () => {
  assert.equal(boardGroup('target'), 'frontend');
  assert.equal(boardGroup('component'), 'frontend');
  assert.equal(boardGroup('service'), 'backend');
  assert.equal(boardGroup('decision'), 'backend');
  assert.equal(boardGroup('evidence'), 'backend');
});

test('a handled annotation is a task, not a confirmed code link', () => {
  const task = taskFromNote({ status: 'handled' });
  assert.equal(task.handled, true);
  assert.equal(task.confirmsEdge, false);
  const raw = JSON.stringify({
    schemaVersion: 1,
    notes: [
      { snapshotId: 'v2', objectId: 'target:cta', text: 'Check the gap', status: 'open', confirmsEdge: true },
      { snapshotId: 'v2', objectId: 'service:placement', text: 'Keep', status: 'handled' },
    ],
  });
  const notes = parseBoard(raw);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].objectId, 'service:placement');
  assert.equal(taskFromNote(notes[0]).confirmsEdge, false);
});

test('a viewpoint note is adopted only when that object has no saved text', () => {
  const empty = adoptViewpointNote([], 'v2', 'target:cta', '  Check the gap  ');
  assert.equal(empty.outcome, 'adopted');
  assert.equal(empty.notes[0].text, 'Check the gap');
  assert.equal(empty.notes[0].status, 'open');
  assert.equal('confirmsEdge' in empty.notes[0], false);
  const kept = adoptViewpointNote(empty.notes, 'v2', 'target:cta', 'Replace it');
  assert.equal(kept.outcome, 'kept');
  assert.equal(kept.notes[0].text, 'Check the gap');
  const blank = adoptViewpointNote(empty.notes, 'v2', 'target:cta', '   ');
  assert.equal(blank.outcome, 'absent');
  assert.equal(blank.notes.length, 1);
});

test('apply an object edit without replacing another note; never revive a deletion implicitly', () => {
  const anchor = { snapshotId: 'v2', objectId: 'target:cta' };
  const value = { text: 'Mine', status: 'open' };
  const other = { snapshotId: 'v2', objectId: 'target:hero', text: 'Their note', status: 'handled' };
  const created = applyBoardEdit([other], anchor, null, value);
  assert.deepEqual(created, { kind: 'changed', notes: [other, { ...anchor, ...value }] });
  assert.deepEqual(applyBoardEdit(created.notes, anchor, null, value), { kind: 'unchanged' });
  assert.deepEqual(applyBoardEdit(created.notes, anchor, null, { ...value, text: 'Stale' }), { kind: 'conflict', current: value });
  assert.deepEqual(applyBoardEdit([other], anchor, value, { ...value, text: 'Stale' }), { kind: 'conflict', current: null });
  assert.deepEqual(applyBoardEdit([other], other, { text: other.text, status: 'handled' }, { text: other.text, status: 'open' }),
    { kind: 'changed', notes: [{ ...other, status: 'open' }] });
});

test('the layer query matches a caption or id and misses a different object', () => {
  assert.equal(layerQueryMatch('Auto-assemble', 'target:cta', ''), true);
  assert.equal(layerQueryMatch('Auto-assemble', 'target:cta', 'assemble'), true);
  assert.equal(layerQueryMatch('Auto-assemble', 'target:cta', 'TARGET:CTA'), true);
  assert.equal(layerQueryMatch('Keep Existing Parts', 'decision:placement', 'assemble'), false);
});


test('persistent board scope requires the exact digest; legacy data is left untouched', async t => {
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  const note = { snapshotId: 'capture-v1', objectId: 'target:region-1', text: 'A only', status: 'handled' };
  const original = globalThis.localStorage;
  const originalFetch = globalThis.fetch;
  const saved = new Map([['pt-board-v1', JSON.stringify({ notes: [note] })]]);
  globalThis.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push([url, options?.method ?? 'GET']);
    return new Response(JSON.stringify({ schemaVersion: 1, notes: [] }), { headers: { etag: '"v1"' } });
  };
  t.after(() => { globalThis.localStorage = original; globalThis.fetch = originalFetch; });
  assert.deepEqual(loadLocalBoard(a), []);
  assert.equal(saveLocalBoard(a.toUpperCase(), [note]), true);
  assert.deepEqual(loadLocalBoard(a), [note]);
  assert.deepEqual(loadLocalBoard(b), []);
  assert.deepEqual(loadLocalBoard(undefined), []);
  assert.equal(saveLocalBoard('', [note]), false);
  assert.equal(JSON.parse(saved.get('pt-board-v1')).notes[0].text, 'A only');
  assert.deepEqual(await loadServerBoard(b), []);
  assert.deepEqual(await saveBoardEdit(a, true, { snapshotId: note.snapshotId, objectId: note.objectId }, null, { text: note.text, status: note.status }), { kind: 'saved' });
  assert.deepEqual(await saveBoardEdit('', true, note, null, null), { kind: 'unavailable' });
  assert.deepEqual(calls, [[`/api/board/${b}`, 'GET'], [`/api/board/${a}`, 'GET'], [`/api/board/${a}`, 'PUT']]);
});

test('server version race retries an unrelated edit, but blocks a concurrent edit to the same object', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const digest = 'c'.repeat(64);
  const anchor = { snapshotId: 'v1', objectId: 'mine' };
  const other = { snapshotId: 'v1', objectId: 'other', text: 'other draft', status: 'open' };
  const own = { text: 'my draft', status: 'open' };
  let notes = [];
  const writes = [];
  globalThis.fetch = async (_url, options) => {
    if (options.method !== 'PUT') {
      return new Response(JSON.stringify({ schemaVersion: 1, notes }), { headers: { etag: `"${notes.length}"` } });
    }
    const body = JSON.parse(options.body);
    writes.push(options.headers['if-match']);
    if (writes.length === 1) {
      notes = [other];
      return new Response('', { status: 412 });
    }
    notes = body.notes;
    return new Response('');
  };
  assert.deepEqual(await saveBoardEdit(digest, true, anchor, null, own), { kind: 'saved' });
  assert.deepEqual(notes, [other, { ...anchor, ...own }]);
  assert.deepEqual(writes, ['"0"', '"1"']);
  assert.deepEqual(await saveBoardEdit(digest, true, anchor, null, { ...own, text: 'outdated' }),
    { kind: 'conflict', current: own });
  assert.equal(writes.length, 2);
  assert.deepEqual(await saveBoardEdit(digest, true, anchor, null, own), { kind: 'saved' });
  assert.equal(writes.length, 2); // Retry after lost acknowledgement.
});
