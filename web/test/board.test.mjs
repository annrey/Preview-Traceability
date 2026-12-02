import assert from 'node:assert/strict';
import test from 'node:test';

import { adoptViewpointNote, boardGroup, layerQueryMatch, mergeBoardNotes, parseBoard, taskFromNote, loadLocalBoard, saveLocalBoard, loadServerBoard, saveServerBoard } from '../src/board.ts';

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

test('a local note survives when the server already has a different object', () => {
  const server = [{ snapshotId: 'v2', objectId: 'target:hero', text: 'Server note', status: 'open' }];
  const local = [{ snapshotId: 'v2', objectId: 'target:cta', text: 'Browser note', status: 'handled' }];
  const merged = mergeBoardNotes(local, server);
  assert.equal(merged.length, 2);
  assert.equal(merged.find(note => note.objectId === 'target:cta').text, 'Browser note');
  assert.equal(merged.find(note => note.objectId === 'target:cta').status, 'handled');
  assert.equal(merged.find(note => note.objectId === 'target:hero').text, 'Server note');
  const filled = mergeBoardNotes(
    [{ snapshotId: 'v2', objectId: 'target:hero', text: '', status: 'open' }],
    server,
  );
  assert.equal(filled.length, 1);
  assert.equal(filled[0].text, 'Server note');
  assert.equal('confirmsEdge' in filled[0], false);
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
    return new Response(JSON.stringify({ schemaVersion: 1, notes: [] }));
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
  assert.equal(await saveServerBoard(a, [note]), true);
  assert.equal(await saveServerBoard(undefined, [note]), false);
  assert.deepEqual(calls, [[`/api/board/${b}`, 'GET'], [`/api/board/${a}`, 'PUT']]);
});
