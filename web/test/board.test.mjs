import assert from 'node:assert/strict';
import test from 'node:test';

import { boardGroup, parseBoard, taskFromNote } from '../src/board.ts';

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
