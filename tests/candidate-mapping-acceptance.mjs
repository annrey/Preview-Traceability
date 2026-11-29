// Run after `cargo build --locked`: node tests/candidate-mapping-acceptance.mjs
// Synthetic acceptance for the local candidate-mapping prototype. The cache
// command is the only network-permitted setup step; mapping loads cached model
// files through the user-defined local loader and has no hub download path.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const binary = 'target/debug/preview-provenance';
const artifact = 'examples/captured-orders.bundle.json';
const expected = JSON.parse(readFileSync('examples/candidate-mapping.expected.json', 'utf8'));
const PINNED_MODEL_REVISION = '751bff37182d3f1213fa05d7196b954e230abad9';
const dir = mkdtempSync(join(tmpdir(), 'pt-candidate-map-'));
const cache = join(dir, 'model-cache');
const scanPath = join(dir, 'scan.json');

function run(args, options = {}) {
  return execFileSync(binary, args, {
    encoding: 'utf8',
    env: { ...process.env, ...(options.env ?? {}) },
  });
}
function runJson(args, options = {}) {
  return JSON.parse(run(args, options)).result;
}
function runEnvelope(args, options = {}) {
  return JSON.parse(run(args, options));
}
function failedEnvelope(proc) {
  const envelope = JSON.parse(proc.stdout);
  assert.equal(envelope.schemaVersion, 1);
  assert.equal(envelope.status, 'error');
  return envelope;
}
function mapWithScan(inputScanPath, name) {
  const output = runJson([
    'map-candidates', artifact, expected.snapshot, inputScanPath, expected.scanSnapshot,
    '--cache-dir', cache, '--top', String(expected.top),
  ]);
  const outputPath = join(dir, name);
  writeFileSync(outputPath, JSON.stringify(output, null, 2));
  run(['validate', outputPath]);
  return output;
}
function mappingEdges(bundle, objectId) {
  const version = bundle.versions.find(v => v.id === expected.snapshot);
  return version.edges
    .filter(edge => edge.from === objectId && edge.type === 'calls' && edge.mappingCandidate)
    .sort((a, b) => b.mappingCandidate.score - a.mappingCandidate.score);
}
function assertProvenance(edge) {
  assert.equal(edge.inferred, true);
  const candidate = edge.mappingCandidate;
  assert.equal(candidate.extractor, 'fastembed-rs');
  assert.equal(candidate.model, 'AllMiniLML6V2Q');
  assert.equal(candidate.modelRevision, PINNED_MODEL_REVISION);
  assert.equal(candidate.ranker, 'structural-hybrid');
  assert.equal(candidate.rankerVersion, '4');
  assert.match(candidate.inputDigest, /^[0-9a-f]{64}$/);
  assert.equal(typeof candidate.score, 'number');
  assert.ok(Array.isArray(candidate.matchedFields));
}

const scanJson = JSON.stringify(runJson(['scan', 'examples/candidate-mapping-src', expected.scanSnapshot]));
writeFileSync(scanPath, scanJson);
const wrongHfHome = join(dir, 'wrong-hf-home');
const cacheResult = runJson(['cache-candidate-model', '--cache-dir', cache], { env: { HF_HOME: wrongHfHome } });
assert.equal(cacheResult.status, 'cached');
assert.equal(cacheResult.modelRevision, PINNED_MODEL_REVISION);
assert.equal(existsSync(join(cache, 'models--Xenova--all-MiniLM-L6-v2')), true);
assert.equal(existsSync(join(wrongHfHome, 'models--Xenova--all-MiniLM-L6-v2')), false);

// Explicit cache setup repairs a damaged cached tokenizer instead of repeating a cache hit,
// without deleting unrelated healthy revisions that share the cache root.
const modelCache = join(cache, 'models--Xenova--all-MiniLM-L6-v2');
const healthySnapshot = join(modelCache, 'snapshots', 'healthy-other-revision');
mkdirSync(healthySnapshot, { recursive: true });
writeFileSync(join(healthySnapshot, 'keep.txt'), 'healthy');
const cachedTokenizer = join(modelCache, 'snapshots', cacheResult.modelRevision, 'tokenizer.json');
const usesSharedBlob = lstatSync(cachedTokenizer).isSymbolicLink();
if (usesSharedBlob) symlinkSync(realpathSync(cachedTokenizer), join(healthySnapshot, 'tokenizer.json'));
writeFileSync(cachedTokenizer, 'not-json');
const repaired = runJson(['cache-candidate-model', '--cache-dir', cache]);
assert.equal(repaired.status, 'cached');
assert.notEqual(readFileSync(cachedTokenizer, 'utf8'), 'not-json');
assert.equal(readFileSync(join(healthySnapshot, 'keep.txt'), 'utf8'), 'healthy');
if (usesSharedBlob) assert.equal(readFileSync(join(healthySnapshot, 'tokenizer.json'), 'utf8'), readFileSync(cachedTokenizer, 'utf8'));

const draft = mapWithScan(scanPath, 'draft.json');
const perObject = {};
let objectsWithCorrectWithinTop = 0;
let correctSuggestions = 0;
let candidateSuggestions = 0;
for (const [objectId, expectedSource] of Object.entries(expected.mappings)) {
  const edges = mappingEdges(draft, objectId);
  assert.ok(edges.length > 0, `${objectId} produced no candidate rows`);
  edges.forEach(assertProvenance);
  const rank = edges.findIndex(edge => edge.to === expectedSource) + 1;
  perObject[objectId] = { expectedSource, rank: rank || null, top: edges.map(edge => ({ id: edge.to, score: edge.mappingCandidate.score, state: edge.confirmation?.state ?? 'candidate' })) };
  if (rank > 0 && rank <= expected.top) objectsWithCorrectWithinTop += 1;
  const topEdges = edges.slice(0, expected.top);
  candidateSuggestions += topEdges.length;
  correctSuggestions += topEdges.filter(edge => edge.to === expectedSource).length;
  const confidentWrong = edges.filter(edge => !edge.confirmation && edge.to !== expectedSource);
  assert.deepEqual(confidentWrong, [], `${objectId} produced a confident wrong mapping`);
}
const hitRateAt3 = objectsWithCorrectWithinTop / Object.keys(expected.mappings).length;
const precisionAt3 = correctSuggestions / candidateSuggestions;

// Same-label controls may be ambiguous, but ambiguity must be explicit rather than a confident wrong choice.
for (const objectId of expected.negativeCases.sameLabel) {
  const confidentWrong = mappingEdges(draft, objectId).filter(edge => !edge.confirmation && edge.to !== expected.mappings[objectId]);
  assert.deepEqual(confidentWrong, [], `${objectId} same-label control produced a confident wrong mapping`);
}

// Renamed source: remove the original module and rename only its identity. No confident edge may survive.
const renamedScan = JSON.parse(scanJson);
for (const node of renamedScan.versions[0].nodes) {
  if (node.id === expected.negativeCases.renamedSource.original) {
    node.id = expected.negativeCases.renamedSource.renamed;
    node.label = 'workflowEntry';
    node.codeLinks[0].path = 'src/workflowEntry.ts';
    node.codeLinks[0].symbol = 'workflowEntry';
  }
}
const renamedPath = join(dir, 'renamed-scan.json');
writeFileSync(renamedPath, JSON.stringify(renamedScan));
const renamedDraft = mapWithScan(renamedPath, 'renamed-draft.json');
const renamedEdges = mappingEdges(renamedDraft, expected.negativeCases.renamedSource.object);
assert.ok(renamedEdges.length > 0, 'renamed-source negative produced no reviewer-visible candidates');
assert.ok(renamedEdges.every(edge => ['unresolved', 'stale'].includes(edge.confirmation?.state)), 'renamed source produced a confident mapping');

// Wrong revision: the same source identity is present, but its anchor belongs to another revision and must be stale.
const wrongRevisionScan = JSON.parse(scanJson);
for (const node of wrongRevisionScan.versions[0].nodes) {
  for (const link of node.codeLinks ?? []) link.revision = 'wrong-revision';
}
const wrongRevisionPath = join(dir, 'wrong-revision-scan.json');
writeFileSync(wrongRevisionPath, JSON.stringify(wrongRevisionScan));
const wrongRevisionDraft = mapWithScan(wrongRevisionPath, 'wrong-revision-draft.json');
const wrongEdges = mappingEdges(wrongRevisionDraft, expected.negativeCases.wrongRevision.object);
const wrongEdge = wrongEdges.find(edge => edge.to === expected.negativeCases.wrongRevision.source);
assert.equal(wrongEdge?.confirmation?.state, 'stale');

// A typo in the scan snapshot must fail distinctly rather than emit an empty successful draft.
const missingSnapshot = spawnSync(binary, [
  'map-candidates', artifact, expected.snapshot, scanPath, 'missing-scan-snapshot', '--cache-dir', cache,
], { encoding: 'utf8' });
assert.notEqual(missingSnapshot.status, 0);
const missingSnapshotError = failedEnvelope(missingSnapshot).error;
assert.equal(missingSnapshotError.code, 'snapshot_not_found');
assert.match(missingSnapshotError.message, /missing-scan-snapshot/);

// A missing cache must refuse generation and point at the explicit cache command.
const emptyCache = join(dir, 'empty-cache');
const missingCache = spawnSync(binary, [
  'map-candidates', artifact, expected.snapshot, scanPath, expected.scanSnapshot, '--cache-dir', emptyCache,
], { encoding: 'utf8' });
assert.notEqual(missingCache.status, 0);
assert.match(failedEnvelope(missingCache).error.message, /cache-candidate-model/);

// Trust boundary: impact/path/review expose candidate status rather than treating it as confirmed structure.
const impact = runJson(['impact', join(dir, 'draft.json'), expected.snapshot, expected.mappings['target:review-draft']]);
assert.equal(impact.items.some(item => item.id === 'target:review-draft'), false);
assert.equal(impact.candidates.some(item => item.id === 'target:review-draft'), true);

const pathResult = runJson(['path', join(dir, 'draft.json'), expected.snapshot, 'target:review-draft', expected.mappings['target:review-draft']]);
assert.equal(pathResult.status, 'inferred_only');
assert.deepEqual(pathResult.edges, []);

const draftBytes = readFileSync(join(dir, 'draft.json'));
const finding = {
  schemaVersion: 1,
  anchor: {
    snapshotId: expected.snapshot,
    objectId: 'target:review-draft',
    bundleSha256: createHash('sha256').update(draftBytes).digest('hex'),
  },
  title: 'synthetic candidate boundary check',
  reproduction: 'inspect the mapped draft',
  expected: 'model candidates remain distinguishable',
  actual: 'acceptance fixture',
};
const findingPath = join(dir, 'finding.json');
writeFileSync(findingPath, JSON.stringify(finding));
const review = runJson(['review', join(dir, 'draft.json'), findingPath]);
assert.equal(review.bundleVerification, 'verified');
const reviewedCandidates = review.outgoingEdges.filter(edge => edge.mappingCandidate);
assert.ok(reviewedCandidates.length > 0);
assert.ok(reviewedCandidates.every(edge => edge.inferred === true && edge.confirmation));

// M2 evidence loop: compact summary, purpose-built proof check, and structured ledger.
const summaryDraftPath = join(dir, 'summary-draft.json');
const summaryOutput = runEnvelope([
  'map-candidates', artifact, expected.snapshot, scanPath, expected.scanSnapshot,
  '--cache-dir', cache, '--top', String(expected.top), '--out', summaryDraftPath, '--format', 'summary',
]);
assert.equal(JSON.stringify(summaryOutput).includes('pngBase64'), false);
const summary = summaryOutput.result;
assert.equal(summary.status, 'drafted');
assert.ok(summary.candidateCount > 0);
assert.ok(summary.objects.every(object => object.candidates.every(candidate => candidate.rank >= 1 && candidate.sourceNodeId)));
run(['validate', summaryDraftPath]);
const missingSummaryOut = spawnSync(binary, [
  'map-candidates', artifact, expected.snapshot, scanPath, expected.scanSnapshot,
  '--cache-dir', cache, '--format', 'summary',
], { encoding: 'utf8' });
assert.notEqual(missingSummaryOut.status, 0);
assert.match(failedEnvelope(missingSummaryOut).error.message, /--format summary requires --out/);
for (const input of [artifact, scanPath]) {
  const overwrite = spawnSync(binary, [
    'map-candidates', artifact, expected.snapshot, scanPath, expected.scanSnapshot,
    '--cache-dir', cache, '--out', input, '--format', 'summary',
  ], { encoding: 'utf8' });
  assert.notEqual(overwrite.status, 0);
  const overwriteError = failedEnvelope(overwrite).error;
assert.equal(overwriteError.code, 'conflict');
assert.match(overwriteError.message, /must not overwrite an input bundle/);
}

// Re-ranking replaces unconfirmed stale candidates, while a confirmed candidate remains
// visibly tied to the input digest that originally produced it.
const revisedScan = JSON.parse(scanJson);
revisedScan.versions[0].nodes.push({
  id: 'module:zz-extra.ts', kind: 'service', label: 'zz-extra', description: 'extra module',
  codeLinks: [{ path: 'zz-extra.ts', symbol: 'zz-extra', language: 'typescript', revision: expected.scanSnapshot }],
});
const revisedScanPath = join(dir, 'revised-scan.json');
writeFileSync(revisedScanPath, JSON.stringify(revisedScan));
const rerankInputPath = join(dir, 'rerank-input.json');
writeFileSync(rerankInputPath, readFileSync(summaryDraftPath));
run(['confirm', rerankInputPath, expected.snapshot, 'target:review-draft', expected.mappings['target:review-draft'], '--type', 'calls']);
const rerankedSummary = runJson([
  'map-candidates', rerankInputPath, expected.snapshot, revisedScanPath, expected.scanSnapshot,
  '--cache-dir', cache, '--top', String(expected.top), '--out', join(dir, 'reranked-draft.json'), '--format', 'summary',
]);
assert.equal(rerankedSummary.retainedCandidateCount, 1);
const rerankedRows = rerankedSummary.objects.flatMap(object => object.candidates);
assert.ok(rerankedRows.every(candidate => /^[0-9a-f]{64}$/.test(candidate.inputDigest) && candidate.modelRevision === PINNED_MODEL_REVISION && candidate.ranker === 'structural-hybrid' && candidate.rankerVersion === '4'));
assert.equal(rerankedRows.filter(candidate => candidate.inputDigest !== rerankedSummary.provenance.inputDigest).length, 1);
assert.equal(rerankedRows.filter(candidate => candidate.inputDigest !== rerankedSummary.provenance.inputDigest)[0].state, 'confirmed');
const unchangedSummary = runJson([
  'map-candidates', rerankInputPath, expected.snapshot, scanPath, expected.scanSnapshot,
  '--cache-dir', cache, '--top', String(expected.top), '--out', join(dir, 'unchanged-reranked-draft.json'), '--format', 'summary',
]);
assert.equal(unchangedSummary.retainedCandidateCount, 1, 'confirmed candidate retained across an unchanged rerank must be counted');

const zeroProof = spawnSync(binary, ['check-mapping-proof', join(dir, 'draft.json'), expected.snapshot, 'target:review-draft'], { encoding: 'utf8' });
assert.equal(zeroProof.status, 1);
assert.deepEqual(failedEnvelope(zeroProof).error.details.report.failures, ['zeroConfirmedCandidateSourceEdges']);

const proofPath = join(dir, 'proof.json');
writeFileSync(proofPath, draftBytes);
const correctSource = expected.mappings['target:review-draft'];
run(['confirm', proofPath, expected.snapshot, 'target:review-draft', correctSource, '--type', 'calls']);
const proofBytes = readFileSync(proofPath);
const proofFinding = {
  ...finding,
  anchor: { ...finding.anchor, bundleSha256: createHash('sha256').update(proofBytes).digest('hex') },
};
const proofFindingPath = join(dir, 'proof-finding.json');
writeFileSync(proofFindingPath, JSON.stringify(proofFinding));
const proof = runJson(['check-mapping-proof', proofPath, expected.snapshot, 'target:review-draft', '--finding', proofFindingPath]);
assert.equal(proof.status, 'passed');
assert.equal(proof.confirmedCandidateSourceLinkCount, 1);
assert.equal(proof.confirmedCandidateSourceLinks[0].to, correctSource);
assert.equal(proof.confirmedNonCandidateSourceLinkCount, 0);

// A pre-existing confirmed non-candidate source link is reported separately instead of
// being counted as candidate proof or triggering a provenance failure.
const ordinaryProofPath = join(dir, 'proof-with-ordinary.json');
const ordinaryBundle = JSON.parse(readFileSync(proofPath, 'utf8'));
const ordinaryEdge = ordinaryBundle.versions[0].edges.find(edge => edge.from === 'target:review-draft' && edge.to === 'service:review-draft' && edge.type === 'calls');
ordinaryEdge.confirmation = { state: 'confirmed', sinceVersion: expected.snapshot };
writeFileSync(ordinaryProofPath, JSON.stringify(ordinaryBundle));
const ordinaryProof = runJson(['check-mapping-proof', ordinaryProofPath, expected.snapshot, 'target:review-draft']);
assert.equal(ordinaryProof.status, 'passed');
assert.equal(ordinaryProof.confirmedCandidateSourceLinkCount, 1);
assert.equal(ordinaryProof.confirmedNonCandidateSourceLinkCount, 1);

// An ordinary confirmed source link by itself is not candidate proof.
const ordinaryOnlyPath = join(dir, 'proof-ordinary-only.json');
const ordinaryOnlyBundle = JSON.parse(readFileSync(join(dir, 'draft.json'), 'utf8'));
ordinaryOnlyBundle.versions[0].edges.find(edge => edge.from === 'target:review-draft' && edge.to === 'service:review-draft' && edge.type === 'calls').confirmation = { state: 'confirmed', sinceVersion: expected.snapshot };
writeFileSync(ordinaryOnlyPath, JSON.stringify(ordinaryOnlyBundle));
const ordinaryOnlyProof = spawnSync(binary, ['check-mapping-proof', ordinaryOnlyPath, expected.snapshot, 'target:review-draft'], { encoding: 'utf8' });
assert.equal(ordinaryOnlyProof.status, 1);
const ordinaryOnlyResult = failedEnvelope(ordinaryOnlyProof).error.details.report;
assert.deepEqual(ordinaryOnlyResult.failures, ['zeroConfirmedCandidateSourceEdges']);
assert.equal(ordinaryOnlyResult.confirmedCandidateSourceLinkCount, 0);
assert.equal(ordinaryOnlyResult.confirmedNonCandidateSourceLinkCount, 1);

const multiplePath = join(dir, 'proof-multiple.json');
writeFileSync(multiplePath, proofBytes);
const wrongCandidate = mappingEdges(JSON.parse(readFileSync(multiplePath, 'utf8')), 'target:review-draft').find(edge => edge.to !== correctSource);
run(['confirm', multiplePath, expected.snapshot, 'target:review-draft', wrongCandidate.to, '--type', 'calls']);
const multipleProof = spawnSync(binary, ['check-mapping-proof', multiplePath, expected.snapshot, 'target:review-draft'], { encoding: 'utf8' });
assert.equal(multipleProof.status, 1);
assert.ok(failedEnvelope(multipleProof).error.details.report.failures.includes('multipleConfirmedCandidateSourceEdges'));

const ledgerPath = join(dir, 'candidate-ledger.json');
const beforeLedgerBundle = readFileSync(proofPath);
const accepted = runJson(['record-candidate-decision', ledgerPath, proofPath, expected.snapshot, 'target:review-draft', correctSource, '--decision', 'confirmed', '--note', 'reviewed correct owner']);
assert.equal(accepted.status, 'recorded');
const rejected = runJson(['record-candidate-decision', ledgerPath, proofPath, expected.snapshot, 'target:review-draft', wrongCandidate.to, '--decision', 'rejected', '--note', 'wrong semantic match']);
assert.equal(rejected.entryCount, 2);
assert.deepEqual(readFileSync(proofPath), beforeLedgerBundle, 'ledger recording mutated the bundle');
const duplicateDecision = spawnSync(binary, ['record-candidate-decision', ledgerPath, proofPath, expected.snapshot, 'target:review-draft', correctSource, '--decision', 'confirmed'], { encoding: 'utf8' });
assert.notEqual(duplicateDecision.status, 0);
const duplicateError = failedEnvelope(duplicateDecision).error;
assert.equal(duplicateError.code, 'conflict');
assert.match(duplicateError.message, /duplicate candidate decision/);
const lockPath = ledgerPath.replace(/\.json$/, '.lock');
const lockReadyPath = join(dir, 'ledger-lock-ready');
const locker = spawn('python3', ['-c', 'import fcntl,sys,time; f=open(sys.argv[1],"w"); fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB); open(sys.argv[2],"w").write("ready"); time.sleep(30)', lockPath, lockReadyPath], { stdio: 'ignore' });
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (let attempt = 0; attempt < 100 && !existsSync(lockReadyPath); attempt += 1) sleep(20);
assert.equal(existsSync(lockReadyPath), true, 'external ledger locker did not start');
const lockerExit = once(locker, 'exit');
try {
  const lockedDecision = spawnSync(binary, ['record-candidate-decision', ledgerPath, proofPath, expected.snapshot, 'target:review-draft', wrongCandidate.to, '--decision', 'rejected', '--note', 'wrong semantic match'], { encoding: 'utf8' });
  assert.notEqual(lockedDecision.status, 0);
  const lockedError = failedEnvelope(lockedDecision).error;
assert.equal(lockedError.code, 'conflict');
assert.match(lockedError.message, /ledger is locked/);
} finally {
  locker.kill('SIGTERM');
  await lockerExit;
}

// The same verdict may be recorded again when the reviewer is judging revised bundle bytes.
const revisedProof = JSON.parse(readFileSync(proofPath, 'utf8'));
revisedProof.versions[0].label += ' revised';
const revisedProofPath = join(dir, 'proof-revised.json');
writeFileSync(revisedProofPath, JSON.stringify(revisedProof));
const revisedDecision = runJson(['record-candidate-decision', ledgerPath, revisedProofPath, expected.snapshot, 'target:review-draft', correctSource, '--decision', 'confirmed', '--note', 'same judgment on revised bytes']);
assert.equal(revisedDecision.entryCount, 3);

const report = {
  status: 'measured',
  model: 'AllMiniLML6V2Q',
  modelRevision: cacheResult.modelRevision,
  precisionAt3,
  hitRateAt3,
  correctSuggestions,
  candidateSuggestions,
  objectsMeasured: Object.keys(expected.mappings).length,
  perObject,
  negativeCases: {
    sameLabel: 'no confident wrong mappings',
    renamedSource: 'all reviewer-visible candidates unresolved or stale',
    wrongRevision: 'stale',
    trustBoundary: 'impact separates candidates, path stays inferred_only, and review preserves inferred/confirmation metadata',
  },
};
console.log(JSON.stringify(report, null, 2));
assert.ok(precisionAt3 >= (1 / 3) - 1e-9, `precision@3 too low for even the synthetic smoke gate: ${precisionAt3}`);
