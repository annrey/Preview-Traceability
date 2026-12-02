import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inspectCard, parseCard, saveCard, loadCard, serializeCard, matchingCards, MAX_CARD_BYTES } from '../src/qa-portable.ts';
import { bundleSha256Hex } from '../src/finding.ts';
import { comparePortableMarkup } from '../src/views/compare-panel.ts';
class Store { map = new Map(); get length(){return this.map.size} key(i){return [...this.map.keys()][i] ?? null} getItem(k){return this.map.get(k) ?? null} setItem(k,v){this.map.set(k,v)} }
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

test('matching uses both finding ID and original digest and preserves ambiguity', async () => {
 const c = await parseCard(await readFile(new URL('../../examples/qa-portable/web-selected-message.json', import.meta.url),'utf8'));
 const s = new Store(); const a = await saveCard(s,c); const b = await saveCard(s,{...c,receipt:{...c.receipt,id:'another-receipt'}});
 assert.deepEqual(await matchingCards(s,c.findingId,c.original.bundleDigest),[a,b].sort());
 assert.deepEqual(await matchingCards(s,c.findingId,c.candidate.bundleDigest),[]);
 assert.deepEqual(await matchingCards(s,'0'.repeat(64),c.original.bundleDigest),[]);
});

// Human check: download the card, then import that file in another browser.
// Manual two-browser pass was not run; downloaded file bytes are the stand-in.
function syntheticBundle(description) {
  return JSON.stringify({
    schemaVersion: 1,
    versions: [{ id: 'review', label: 'Synthetic limit', nodes: [{ id: 'obj', kind: 'target', label: 'Synthetic limit', description }], edges: [] }],
  });
}
async function cardWithPad(pad) {
  const encode = (value) => new TextEncoder().encode(value);
  const originalBundle = syntheticBundle('original');
  const candidateBundle = syntheticBundle(pad);
  const originalDigest = await bundleSha256Hex(encode(originalBundle));
  const candidateDigest = await bundleSha256Hex(encode(candidateBundle));
  const findingJson = JSON.stringify({
    schemaVersion: 1,
    anchor: { snapshotId: 'review', objectId: 'obj', bundleSha256: originalDigest },
    title: 'Synthetic limit',
    reproduction: 'Synthetic',
    expected: 'Round trip',
    actual: 'Boundary',
  });
  return {
    schemaVersion: 1,
    findingId: await bundleSha256Hex(encode(findingJson)),
    findingJson,
    original: { bundleDigest: originalDigest, bundleJson: originalBundle, snapshotId: 'review', objectId: 'obj' },
    candidate: { bundleDigest: candidateDigest, bundleJson: candidateBundle, snapshotId: 'review', objectId: 'obj' },
    receipt: { id: 'limit-receipt', outcome: 'not-run', source: 'fixture-simulation', scope: 'Synthetic exported-file byte limit', evidence: 'fixture:not-a-browser' },
  };
}
function downloadedFileBytes(card) {
  return new TextEncoder().encode(serializeCard(card));
}
test('human check is download the card, then import that file in another browser: exact exported file imports and one byte over fails closed', async () => {
  const empty = await cardWithPad('');
  const one = await cardWithPad('x');
  assert.equal(downloadedFileBytes(one).length - downloadedFileBytes(empty).length, 1);
  const exactPad = MAX_CARD_BYTES - downloadedFileBytes(empty).length;
  const exact = await cardWithPad('x'.repeat(exactPad));
  const downloaded = downloadedFileBytes(exact);
  assert.equal(downloaded.byteLength, MAX_CARD_BYTES);
  await inspectCard(exact);
  const imported = await parseCard(new TextDecoder().decode(downloaded));
  assert.equal(serializeCard(imported), new TextDecoder().decode(downloaded));
  const store = new Store();
  const id = await saveCard(store, exact);
  const stored = store.getItem('preview-qa-card-v1:' + id);
  assert.equal(stored, new TextDecoder().decode(downloaded));
  assert.equal(serializeCard(await loadCard(store, id)), stored);

  const over = await cardWithPad('x'.repeat(exactPad + 1));
  const overFile = downloadedFileBytes(over);
  assert.equal(overFile.byteLength, MAX_CARD_BYTES + 1);
  const legacyCompactBytes = new TextEncoder().encode(JSON.stringify(over)).length;
  assert.ok(legacyCompactBytes <= MAX_CARD_BYTES);
  await assert.rejects(inspectCard(over), /size limit/);
  await assert.rejects(saveCard(new Store(), over), /size limit/);
  await assert.rejects(parseCard(new TextDecoder().decode(overFile)), /size limit/);
});

test('an async browser store commits before readback and can enumerate cards', async () => {
 const card = await parseCard(await readFile(new URL('../../examples/qa-portable/web-selected-message.json', import.meta.url),'utf8'));
 const existing = new Map();
 const store = {
   async keys() { return [...existing.keys()]; },
   async getItem(key) { return existing.get(key) ?? null; },
   async setItem(key, value) { await Promise.resolve(); existing.set(key, value); },
 };
 const id = await saveCard(store, card);
 assert.deepEqual(await loadCard(store, id), card);
 assert.deepEqual(await matchingCards(store, card.findingId, card.original.bundleDigest), [id]);
 await assert.rejects(saveCard({...store, async setItem() { throw new Error('storage unavailable'); }}, {...card, receipt: {...card.receipt, id:'different'}}), /storage unavailable/);
});
