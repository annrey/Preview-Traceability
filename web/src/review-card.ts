import { compatibleBundleSchemaVersion } from './bundle-schema.ts';
import { bundleSha256Hex } from './finding.ts';
import type { Bundle, BundleVersion } from './state.ts';
import type { Node, Check } from './graph.ts';

export const MAX_REVIEW_CARD_BYTES = 8 * 1024 * 1024;
export type CardAnchor = { snapshotId: string; objectId: string };
type CardSide = CardAnchor & { digest: string; json: string };
type Card = { schemaVersion: 1; kind: 'traceblueprint-review-card'; finding: { digest: string; json: string }; before: CardSide; after: CardSide; selectionDigest: string };
type Located = { anchor: CardAnchor; version: BundleVersion; node?: Node };

const sha = /^[a-f0-9]{64}$/;
const id = (s: unknown): s is string => typeof s === 'string' && s.length <= 128 && s.trim() !== '';
const text = (s: unknown): s is string => typeof s === 'string' && s.trim() !== '';
const exact = (s: string) => bundleSha256Hex(new TextEncoder().encode(s));
const selectionDigest = (c: Omit<Card, 'selectionDigest'>) => exact(JSON.stringify([
  c.finding.digest, c.before.digest, c.before.snapshotId, c.before.objectId,
  c.after.digest, c.after.snapshotId, c.after.objectId,
]));
const checkedSize = (s: string, description = 'Input') => {
  const bytes = new TextEncoder().encode(s).length;
  if (bytes > MAX_REVIEW_CARD_BYTES) throw new Error(`${description} exceeds 8 MiB (${bytes.toLocaleString('en-US')} bytes).`);
};
function snapshotContent(snapshot: BundleVersion) {
  // Key order is a serialization detail. Array order and actual field
  // values are retained. This comparison never replaces the file digests.
  return JSON.stringify(snapshot, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
}

// Identity fields cannot have duplicate keys: first/last-wins parsers would
// otherwise disagree about which snapshot or object is being reviewed.
function uniqueJson(raw: string): unknown {
  const value: unknown = JSON.parse(raw);
  const stack: ({ keys: Set<string>; key: boolean } | null)[] = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    const object = stack.at(-1);
    if (c === '{') stack.push({ keys: new Set(), key: true });
    else if (c === '[') stack.push(null);
    else if (c === '}' || c === ']') stack.pop();
    else if (c === ',' && object) object.key = true;
    else if (c === ':' && object) object.key = false;
    else if (c === '"') {
      const start = i++;
      for (; raw[i] !== '"'; i++) if (raw[i] === '\\') i++;
      if (object?.key) {
        const k = JSON.parse(raw.slice(start, i + 1)) as string;
        if (object.keys.has(k)) throw new Error('Duplicate JSON key.');
        object.keys.add(k);
        object.key = false;
      }
    }
  }
  return value;
}

function bundleOf(json: string): Bundle {
  const result = uniqueJson(json) as Bundle;
  if (!compatibleBundleSchemaVersion(result?.schemaVersion) || !Array.isArray(result.versions) || !result.versions.length ||
      result.versions.some(v => !v || !id(v.id) || !Array.isArray(v.nodes) || !Array.isArray(v.edges) ||
        v.nodes.some(n => !n || !id(n.id)))) throw new Error('Unsupported bundle shape.');
  return result;
}

export function listCardVersions(json: string) {
  checkedSize(json);
  return bundleOf(json).versions.map(v => ({
    id: v.id, label: text(v.label) ? v.label : v.id,
    objects: v.nodes.slice(0, 400).map(n => ({ id: n.id, label: text(n.label) ? n.label : n.id })),
  }));
}

function locate(side: CardSide): Located {
  const versions = bundleOf(side.json).versions.filter(v => v.id === side.snapshotId);
  if (versions.length !== 1) throw new Error(versions.length ? 'Ambiguous snapshot ID.' : 'Snapshot is missing.');
  const version = versions[0];
  const nodes = version.nodes.filter(n => n.id === side.objectId);
  if (nodes.length > 1) throw new Error('Ambiguous object ID.');
  return { anchor: { snapshotId: side.snapshotId, objectId: side.objectId }, version, node: nodes[0] };
}

function originalFinding(json: string) {
  const f = uniqueJson(json) as { schemaVersion?: unknown; anchor?: Partial<CardAnchor> & { bundleSha256?: string; runId?: string }; title?: string; actual?: string; runReceipt?: { kind?: string; runId?: string; snapshotId?: string; capturedAt?: string } };
  if ((f?.schemaVersion !== 1 && f?.schemaVersion !== 2) || !id(f.anchor?.snapshotId) || !id(f.anchor?.objectId) ||
      typeof f.anchor?.bundleSha256 !== 'string' || !sha.test(f.anchor.bundleSha256) || !text(f.title) || !text(f.actual)) {
    throw new Error('Use an original finding exported with an exact bundle anchor.');
  }
  const receipt = f.schemaVersion === 2 && f.runReceipt?.kind === 'assembly-simulation' &&
    id(f.runReceipt.runId) && f.runReceipt.runId === f.anchor.runId &&
    f.runReceipt.snapshotId === f.anchor.snapshotId && text(f.runReceipt.capturedAt)
    ? { runId: f.runReceipt.runId, capturedAt: f.runReceipt.capturedAt } : undefined;
  return { snapshotId: f.anchor.snapshotId, objectId: f.anchor.objectId, digest: f.anchor.bundleSha256, title: f.title, actual: f.actual, receipt };
}

export async function createReviewCard(findingJson: string, beforeJson: string, afterJson: string, after: CardAnchor) {
  checkedSize(findingJson, 'Original finding');
  checkedSize(beforeJson, 'Original bundle');
  checkedSize(afterJson, 'Comparison bundle');
  const finding = originalFinding(findingJson);
  const card: Omit<Card, 'selectionDigest'> = {
    schemaVersion: 1, kind: 'traceblueprint-review-card',
    finding: { digest: await exact(findingJson), json: findingJson },
    before: { digest: finding.digest, json: beforeJson, snapshotId: finding.snapshotId, objectId: finding.objectId },
    after: { digest: await exact(afterJson), json: afterJson, snapshotId: after.snapshotId, objectId: after.objectId },
  };
  const raw = JSON.stringify({ ...card, selectionDigest: await selectionDigest(card) });
  return readReviewCard(raw);
}

export async function readReviewCard(raw: string) {
  const size = new TextEncoder().encode(raw).length;
  if (size > MAX_REVIEW_CARD_BYTES) {
    throw new Error(`Combined review card exceeds 8 MiB (${size.toLocaleString('en-US')} bytes). It includes the complete finding and both bundles; nothing has been truncated.`);
  }
  const card = uniqueJson(raw) as Card;
  const part = (p: Card['finding'] | undefined) => typeof p?.digest === 'string' && sha.test(p.digest) && text(p.json);
  const side = (s: CardSide | undefined) => part(s) && id(s?.snapshotId) && id(s?.objectId);
  if (card?.schemaVersion !== 1 || card.kind !== 'traceblueprint-review-card' || !part(card.finding) || !side(card.before) || !side(card.after) ||
      typeof card.selectionDigest !== 'string' || !sha.test(card.selectionDigest)) {
    throw new Error('Unsupported review card.');
  }
  const [f, b, a] = await Promise.all([exact(card.finding.json), exact(card.before.json), exact(card.after.json)]);
  if (f !== card.finding.digest) throw new Error('Original finding digest mismatch.');
  if (b !== card.before.digest) throw new Error('Original bundle digest mismatch.');
  if (a !== card.after.digest) throw new Error('Comparison bundle digest mismatch.');
  const finding = originalFinding(card.finding.json);
  if (finding.digest !== b || finding.snapshotId !== card.before.snapshotId || finding.objectId !== card.before.objectId) {
    throw new Error('Finding anchor does not match the original card object.');
  }
  if (await selectionDigest(card) !== card.selectionDigest) throw new Error('Comparison selection digest mismatch.');
  const before = locate(card.before);
  if (!before.node) throw new Error('Original object is missing.');
  const after = a === b && card.after.snapshotId === card.before.snapshotId ? undefined : locate(card.after);
  if (!after || (before.version.id === after.version.id && snapshotContent(before.version) === snapshotContent(after.version))) {
    throw new Error('Selected snapshot has not changed. Choose a different comparison revision.');
  }
  return { raw, finding, before, after, findingId: f, beforeDigest: b, afterDigest: a };
}

export type ReviewCard = Awaited<ReturnType<typeof readReviewCard>>;

export function cardFacts(side: Located) {
  const { node, version } = side;
  if (!node) return { code: [], checks: [] };
  const links = Array.isArray(node.codeLinks) ? node.codeLinks.flatMap(link => link && text(link.path) && text(link.symbol)
    ? [`${link.path} :: ${link.symbol}${text(link.revision) ? ` (${link.revision})` : ''}`] : []).slice(0, 8) : [];
  if (!links.length && text(node.source)) links.push(node.source);
  const supports = new Set(version.edges.filter(edge => edge?.from === node.id && edge.type === 'supportedBy' &&
    (edge.confirmation?.state === 'confirmed' || (edge.confirmation === undefined && edge.inferred !== true)))
    .map(edge => edge.to));
  const declared = (check: Check | undefined, label: string) =>
    check && text(check.revision) && text(check.method) && text(check.expected) && typeof check.observed === 'string'
      ? [{ check, label }] : [];
  const counts = new Map<string, number>();
  for (const candidate of version.nodes) counts.set(candidate.id, (counts.get(candidate.id) ?? 0) + 1);
  return {
    code: links,
    trigger: text(node.description) ? node.description : undefined,
    checks: [...declared(node.check, 'Selected object'), ...version.nodes.filter(n => n.kind === 'evidence' && supports.has(n.id) &&
      counts.get(n.id) === 1)
      .flatMap(n => declared(n.check, text(n.label) ? n.label : n.id))].slice(0, 12),
  };
}
