import { bundleSha256Hex } from './finding.ts';
import type { Bundle } from './state.ts';

// Exact UTF-8 JSON texts, bounded to keep local handoffs manageable. Hashes
// identify bytes, not the truth of any observation or correspondence.
export const MAX_CARD_BYTES = 8 * 1024 * 1024;
// One limit: the UTF-8 bytes of the card file. serializeCard pretty-prints and
// appends a newline, so compact JSON.stringify is smaller than the download.
function cardFileBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
function rejectOversizedCardFile(bytes: Uint8Array): void {
  if (bytes.length > MAX_CARD_BYTES) throw new Error('QA card exceeds size limit.');
}
export type PortableCard = {
  schemaVersion: 1;
  findingId: string; findingJson: string;
  original: { bundleDigest: string; bundleJson: string; snapshotId: string; objectId: string };
  candidate: { bundleDigest: string; bundleJson: string; snapshotId: string; objectId: string };
  receipt: { id: string; outcome: 'not-run' | 'blocked' | 'pass' | 'fail'; source: 'original-observation' | 'later-retest' | 'fixture-simulation'; scope: string; evidence: string };
};
const sha = /^[0-9a-f]{64}$/;
const text = (x: unknown, max = 2000): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
const hash = (s: string) => bundleSha256Hex(new TextEncoder().encode(s));
// JSON.parse accepts duplicate member names; reject them before trusting IDs.
function strictJson(source: string): unknown {
  const value: unknown = JSON.parse(source);
  const stack: {object: boolean; expectKey: boolean; keys: Set<string>}[] = [];
  for (let i = 0; i < source.length; i++) {
    const c = source[i], top = () => stack[stack.length - 1];
    if (c === '{' || c === '[') stack.push({object:c === '{',expectKey:c === '{',keys:new Set()});
    else if (c === '}' || c === ']') stack.pop();
    else if (c === ',' && top()?.object) top().expectKey = true;
    else if (c === ':' && top()?.object) top().expectKey = false;
    else if (c === '"') {
      const start = i++;
      while (i < source.length && source[i] !== '"') { if (source[i] === '\\') i++; i++; }
      if (top()?.object && top().expectKey) {
        const key: string = JSON.parse(source.slice(start, i + 1));
        if (top().keys.has(key)) throw new Error('Duplicate JSON object key.');
        top().keys.add(key); top().expectKey = false;
      }
    }
  }
  return value;
}
function resolve(json: string, snapshotId: string, objectId: string): { bundle: Bundle; status: 'present' | 'missing' } {
  const bundle = strictJson(json) as Bundle;
  if (bundle?.schemaVersion !== 1 || !Array.isArray(bundle.versions)) throw new Error('Invalid bundle shape.');
  const versions = bundle.versions.filter(v => v.id === snapshotId);
  if (versions.length > 1) throw new Error('Ambiguous snapshot ID.');
  if (!versions.length) return { bundle, status: 'missing' };
  if (!Array.isArray(versions[0].nodes)) throw new Error('Invalid snapshot nodes.');
  const matches = versions[0].nodes.filter(n => n.id === objectId);
  if (matches.length > 1) throw new Error('Ambiguous object ID.');
  return { bundle, status: matches.length ? 'present' : 'missing' };
}
export async function inspectCard(input: unknown) {
  if (!input || typeof input !== 'object') throw new Error('Invalid QA card.');
  const c = input as PortableCard;
  if (c.schemaVersion !== 1 || !sha.test(c.findingId ?? '') || !c.original || !c.candidate || !c.receipt
    || !sha.test(c.original.bundleDigest ?? '') || !sha.test(c.candidate.bundleDigest ?? '')
    || !text(c.findingJson, MAX_CARD_BYTES) || !text(c.original.bundleJson, MAX_CARD_BYTES) || !text(c.candidate.bundleJson, MAX_CARD_BYTES)
    || !text(c.original.snapshotId, 128) || !text(c.original.objectId, 128) || !text(c.candidate.snapshotId, 128) || !text(c.candidate.objectId, 128)
    || !text(c.receipt.id, 128) || !text(c.receipt.scope) || typeof c.receipt.evidence !== 'string' || c.receipt.evidence.length > 2000
    || !['not-run','blocked','pass','fail'].includes(c.receipt.outcome) || !['original-observation','later-retest','fixture-simulation'].includes(c.receipt.source)) throw new Error('Invalid QA card fields.');
  rejectOversizedCardFile(cardFileBytes(serializeCard(c)));
  const [findingId, originalDigest, candidateDigest] = await Promise.all([hash(c.findingJson), hash(c.original.bundleJson), hash(c.candidate.bundleJson)]);
  if (findingId !== c.findingId) throw new Error('Finding ID does not match its bytes.');
  if (originalDigest !== c.original.bundleDigest) throw new Error('Original bundle digest mismatch.');
  if (candidateDigest !== c.candidate.bundleDigest) throw new Error('Candidate bundle digest mismatch.');
  const finding = strictJson(c.findingJson) as {anchor?: {bundleSha256?: string; snapshotId?: string; objectId?: string}};
  if (finding?.anchor?.bundleSha256 !== originalDigest || finding?.anchor?.snapshotId !== c.original.snapshotId || finding?.anchor?.objectId !== c.original.objectId) throw new Error('Finding anchor does not match original.');
  const original = resolve(c.original.bundleJson, c.original.snapshotId, c.original.objectId);
  if (original.status !== 'present') throw new Error('Original anchor is missing.');
  const candidate = resolve(c.candidate.bundleJson, c.candidate.snapshotId, c.candidate.objectId);
  return { original, candidate };
}
// A canonical field order makes export and ID deterministic independent of input key order.
export function serializeCard(c: PortableCard): string {
  return JSON.stringify({schemaVersion:1, findingId:c.findingId, findingJson:c.findingJson,
    original:{bundleDigest:c.original.bundleDigest,bundleJson:c.original.bundleJson,snapshotId:c.original.snapshotId,objectId:c.original.objectId},
    candidate:{bundleDigest:c.candidate.bundleDigest,bundleJson:c.candidate.bundleJson,snapshotId:c.candidate.snapshotId,objectId:c.candidate.objectId},
    receipt:{id:c.receipt.id,outcome:c.receipt.outcome,source:c.receipt.source,scope:c.receipt.scope,evidence:c.receipt.evidence}}, null, 2) + '\n';
}
const prefix = 'preview-qa-card-v1:';
export interface AsyncCardStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  keys(): Promise<string[]>;
}
type CardStorage = Storage | AsyncCardStorage;

export async function saveCard(storage: CardStorage, card: PortableCard): Promise<string> {
  await inspectCard(card);
  const bytes = serializeCard(card), id = await hash(bytes), key = prefix + id;
  const existing = await storage.getItem(key);
  if (existing !== null && existing !== bytes) throw new Error('Card ID conflicts with stored bytes.');
  if (existing === null) await storage.setItem(key, bytes);
  if (await storage.getItem(key) !== bytes) throw new Error('Card readback mismatch.');
  return id;
}
export async function loadCard(storage: CardStorage, id: string): Promise<PortableCard> {
  if (!sha.test(id)) throw new Error('Invalid card ID.');
  const bytes = await storage.getItem(prefix + id);
  if (bytes === null) throw new Error('Card not found in this browser.');
  rejectOversizedCardFile(cardFileBytes(bytes));
  if (await hash(bytes) !== id) throw new Error('Stored card ID mismatch.');
  const card = strictJson(bytes) as PortableCard;
  await inspectCard(card);
  return card;
}
export async function parseCard(bytes: string): Promise<PortableCard> {
  rejectOversizedCardFile(cardFileBytes(bytes));
  const card = strictJson(bytes) as PortableCard;
  await inspectCard(card);
  return card;
}

// Every matching card is returned; callers must not guess when there are several.
export async function matchingCards(storage: CardStorage, findingId: string, digest: string): Promise<string[]> {
  const ids: string[] = [];
  const keys = 'keys' in storage ? await storage.keys() : Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    if (!key?.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    const card = await loadCard(storage, id);
    if (card.findingId === findingId && card.original.bundleDigest === digest) ids.push(id);
  }
  return ids.sort();
}
