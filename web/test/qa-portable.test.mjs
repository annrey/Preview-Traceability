import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inspectCard, parseCard, saveCard, loadCard, serializeCard } from '../src/qa-portable.ts';
import { comparePortableMarkup } from '../src/views/compare-panel.ts';
class Store { map = new Map(); getItem(k){return this.map.get(k) ?? null} setItem(k,v){this.map.set(k,v)} }
for (const name of ['web-selected-message','game-landing']) test(`${name}: portable original, candidate, receipt and readback`, async () => {
 const card = await parseCard(await readFile(new URL(`../../examples/qa-portable/${name}.json`, import.meta.url),'utf8'));
 const original = card.original.bundleJson;
 const view = await inspectCard(card);
 assert.equal(card.original.snapshotId,card.candidate.snapshotId);
 assert.notEqual(card.original.bundleDigest,card.candidate.bundleDigest);
 assert.equal(view.candidate.status,'present');
 const store = new Store(), id = await saveCard(store,card);
 assert.equal(await saveCard(store,card),id);
 assert.deepEqual(await loadCard(store,id),card);
 assert.equal((await loadCard(store,id)).original.bundleJson, original);
 assert.equal(serializeCard(await loadCard(store,id)),serializeCard(card));
 const bad = structuredClone(card); bad.candidate.bundleJson += ' ';
 await assert.rejects(inspectCard(bad),/Candidate bundle digest mismatch/);
 const absent = structuredClone(card); absent.candidate.objectId = 'missing';
 const missing = await inspectCard(absent); assert.equal(missing.candidate.status,'missing');
 const markup = comparePortableMarkup(missing.original.bundle.versions[0],card.original.objectId,missing.candidate.bundle.versions[0],absent.candidate.objectId);
 assert.match(markup,/counterpart unavailable/);
 const changed = structuredClone(card); changed.original.bundleJson += ' ';
 await assert.rejects(inspectCard(changed),/Original bundle digest mismatch/);
});
test('portable import rejects duplicate keys and tampered stored bytes', async () => {
 const raw = await readFile(new URL('../../examples/qa-portable/web-selected-message.json', import.meta.url),'utf8');
 await assert.rejects(parseCard(raw.replace('"schemaVersion": 1,','"schemaVersion": 1, "schemaVersion": 1,')), /Duplicate JSON/);
 const c = await parseCard(raw), s = new Store(), id = await saveCard(s,c);
 s.setItem('preview-qa-card-v1:' + id, serializeCard(c) + ' ');
 await assert.rejects(loadCard(s,id), /ID mismatch/);
});
