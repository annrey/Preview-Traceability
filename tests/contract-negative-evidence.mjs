// Run after `cargo build --locked`:
// node --disable-warning=ExperimentalWarning --experimental-strip-types tests/contract-negative-evidence.mjs
// Shared synthetic evidence for the V3 negative distinctions.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { evidenceCheckRows } from '../web/src/compare.ts';
import { checkStripMarkup } from '../web/src/views/compare-panel.ts';

const binary = 'target/debug/preview-provenance';
const bundlePath = 'examples/parity.bundle.json';
const bundleBytes = readFileSync(bundlePath);
const digest = createHash('sha256').update(bundleBytes).digest('hex');

function run(args) {
  const proc = spawnSync(binary, args, { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
  if (proc.status === null) {
    throw new Error(`CLI did not exit before the evidence timeout: ${proc.error?.message || proc.signal || 'terminated'}`);
  }
  return proc;
}
function envelope(args) {
  const proc = run(args);
  assert.ifError(proc.error);
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.status, 'success');
  return parsed;
}
function failure(args, code) {
  const proc = run(args);
  assert.ifError(proc.error);
  assert.notEqual(proc.status, 0, 'command must fail');
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.status, 'error');
  assert.equal(parsed.error.code, code);
  return parsed;
}
function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value));
}
function parityBundle() {
  return JSON.parse(readFileSync(bundlePath));
}

function relationEvidence() {
  const target = { id: 'target:control', label: 'Control', kind: 'target' };
  const confirmedEvidence = {
    id: 'evidence:confirmed', label: 'Confirmed record', kind: 'evidence',
    check: { revision: 'v1', method: 'cli', expected: 'pass', observed: 'pass' },
  };
  const candidateEvidence = {
    id: 'evidence:candidate', label: 'Candidate record', kind: 'evidence',
    check: { revision: 'v1', method: 'cli', expected: 'pass', observed: 'pass' },
  };
  const documentedEvidence = { id: 'evidence:documented', label: 'Documented record', kind: 'evidence' };
  const version = {
    id: 'v1', label: 'Synthetic contract fixture',
    nodes: [target, confirmedEvidence, candidateEvidence, documentedEvidence],
    edges: [
      { from: target.id, to: confirmedEvidence.id, type: 'supportedBy', confirmation: { state: 'confirmed' } },
      { from: target.id, to: candidateEvidence.id, type: 'supportedBy', confirmation: { state: 'unresolved' } },
      { from: target.id, to: documentedEvidence.id, type: 'documentedBy', confirmation: { state: 'confirmed' } },
    ],
  };
  const rows = Object.fromEntries(evidenceCheckRows(version, target.id).map(row => [row.evidenceId, row]));
  assert.equal(rows[confirmedEvidence.id].support, 'confirmed');
  assert.equal(rows[candidateEvidence.id].support, 'candidate');
  assert.equal(rows[documentedEvidence.id].support, 'adjacent');
  assert.notEqual(rows[candidateEvidence.id].support, 'confirmed');
  assert.notEqual(rows[documentedEvidence.id].support, 'confirmed');

  const maskedTarget = { id: 'target:masked', label: 'Masked', kind: 'target' };
  const sharedEvidence = { id: 'evidence:shared', label: 'Shared record', kind: 'evidence' };
  const support = { from: maskedTarget.id, to: sharedEvidence.id, type: 'supportedBy', confirmation: { state: 'confirmed' } };
  const documentation = { from: maskedTarget.id, to: sharedEvidence.id, type: 'documentedBy', confirmation: { state: 'confirmed' } };
  for (const edges of [[support, documentation], [documentation, support]]) {
    const maskedVersion = { id: 'v1', label: 'Synthetic mask fixture', nodes: [maskedTarget, sharedEvidence], edges };
    const [row] = evidenceCheckRows(maskedVersion, maskedTarget.id);
    assert.equal(row.support, 'confirmed');
    assert.equal(row.relation, 'supportedBy');
  }

  return {
    confirmedVsCandidate: {
      expected: 'confirmed support and unresolved candidate support remain distinct',
      observed: [rows[confirmedEvidence.id].support, rows[candidateEvidence.id].support],
    },
    documentedVsSupported: {
      expected: 'confirmed documentation is adjacent context and cannot mask support',
      observed: [rows[documentedEvidence.id].support, 'documentation-order-preserves-supportedBy'],
    },
  };
}

function checkWordingEvidence() {
  const rows = [
    { snapshot: 'v1', evidenceId: 'evidence:no-check', evidenceLabel: 'No check', relation: 'supportedBy', direction: 'outgoing', edgeState: 'confirmed', support: 'confirmed' },
    { snapshot: 'v1', evidenceId: 'evidence:not-run', evidenceLabel: 'Not run', relation: 'supportedBy', direction: 'outgoing', edgeState: 'confirmed', support: 'confirmed', check: { revision: 'v1', method: 'browser', expected: 'rendered', observed: '' } },
  ];
  const html = checkStripMarkup(rows);
  const rowFor = (evidenceId) => {
    const start = html.indexOf(`<code>${evidenceId}</code>`);
    assert.notEqual(start, -1, `${evidenceId} row must be present`);
    return html.slice(start, html.indexOf('</tr>', start));
  };
  const noCheckRow = rowFor('evidence:no-check');
  const notRunRow = rowFor('evidence:not-run');
  const noCheckCell = noCheckRow.includes('<td colspan="4" class="not-tested">No check recorded.</td>');
  const notRunObservedCell = notRunRow.includes('<td class="not-tested">Not run</td>');
  assert.equal(noCheckCell, true, 'missing-check row must use the absence cell');
  assert.equal(notRunObservedCell, true, 'identified-unrun check must mark the observed cell');
  assert(!noCheckRow.includes('<td class="not-tested">Not run</td>'));
  assert(!notRunRow.includes('No check recorded.'));
  assert(!html.includes('Not tested'));
  return {
    missingCheckVsNotRun: {
      expected: 'absence of a structured check is not execution evidence',
      observed: [
        noCheckCell ? 'No check recorded observed in evidence:no-check absence cell' : 'missing absence cell',
        notRunObservedCell ? 'Not run observed in evidence:not-run observed-result cell' : 'missing observed-result cell',
      ],
    },
  };
}

function sourceEvidence(dir) {
  writeFileSync(join(dir, 'gateway.ts'), 'export function route() { return true; }\n');
  const base = parityBundle();
  const link = base.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0];
  link.path = 'gateway.ts';
  delete link.revision;
  const validPath = join(dir, 'source-valid.json');
  writeJson(validPath, base);

  const missingBundle = parityBundle();
  missingBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].path = 'absent.ts';
  const missingPath = join(dir, 'source-missing.json');
  writeJson(missingPath, missingBundle);
  const missing = envelope(['validate', missingPath, '--source-root', dir]).result.sourceResolution;
  assert.equal(missing.references[0].status, 'missingSource');

  const invalidBundle = parityBundle();
  invalidBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].path = '../outside.ts';
  const invalidPath = join(dir, 'source-invalid.json');
  writeJson(invalidPath, invalidBundle);
  const invalid = envelope(['validate', invalidPath, '--source-root', dir]).result.sourceResolution;
  assert.equal(invalid.references[0].status, 'invalidReference');
  assert.notEqual(invalid.references[0].status, missing.references[0].status);

  const offline = envelope(['validate', validPath]).result.sourceResolution;
  assert.equal(offline.status, 'notChecked');
  assert.equal(offline.references[0].status, 'notChecked');

  return {
    invalidVsUnavailableSource: {
      expected: 'invalid references and unavailable files are distinct; offline absence remains visible',
      observed: [invalid.references[0].status, missing.references[0].status, offline.references[0].status],
    },
  };
}

function finding(bundleSha256) {
  const anchor = { snapshotId: 'parity-v1', objectId: 'service:pricing', runId: 'run-a', candidateId: 'A' };
  if (bundleSha256) anchor.bundleSha256 = bundleSha256;
  return {
    schemaVersion: 2,
    anchor,
    runReceipt: {
      schemaVersion: 1,
      kind: 'assembly-simulation',
      provenance: 'self-reported-workbench-observation',
      capturedAt: '2026-11-25T09:30:00.000Z',
      runId: 'run-a',
      snapshotId: 'parity-v1',
      core: [[0, 0]],
      installed: { id: 'B', cells: [[1, 0], [2, 0]] },
      occupied: [[0, 0], [1, 0], [2, 0]],
      observations: [{ candidate: { id: 'A', cells: [[0, 0], [1, 0]] }, result: 'overlap', overlaps: [[0, 0]] }],
    },
    title: 'Synthetic finding',
    reproduction: 'run',
    expected: 'visible',
    actual: 'hidden',
  };
}

function digestEvidence(dir) {
  const wrongPath = join(dir, 'wrong-digest-finding.json');
  writeJson(wrongPath, finding('0'.repeat(64)));
  const wrong = failure(['review', bundlePath, wrongPath], 'bundle_digest_mismatch');

  const absentPath = join(dir, 'absent-digest-finding.json');
  writeJson(absentPath, finding(undefined));
  const absent = envelope(['review', bundlePath, absentPath]);
  assert.equal(absent.result.bundleVerification, 'legacyUnverified');
  assert.notEqual(absent.result.bundleVerification, 'verified');

  return {
    wrongVsAbsentDigest: {
      expected: 'wrong digest fails closed; absent digest remains readable but unverified',
      observed: [wrong.error.code, absent.result.bundleVerification],
    },
  };
}

function schemaEvidence(dir) {
  const legacy = envelope(['validate', bundlePath]).result.schema;
  assert.equal(legacy.inputVersion, '1');
  assert.equal(legacy.compatibility, 'legacy-v1');

  const unsupportedBundle = parityBundle();
  unsupportedBundle.schemaVersion = '2.0.0';
  const unsupportedPath = join(dir, 'unsupported-schema.json');
  writeJson(unsupportedPath, unsupportedBundle);
  const unsupported = failure(['validate', unsupportedPath], 'invalid_bundle');
  assert.match(unsupported.error.message, /unsupported schemaVersion/);

  return {
    legacyVsUnsupportedSchema: {
      expected: 'legacy integer 1 remains compatible while unsupported majors fail',
      observed: [legacy.compatibility, unsupported.error.code],
    },
  };
}

const dir = mkdtempSync(join(tmpdir(), 'pt-contract-negative-evidence-'));
const cases = {
  ...relationEvidence(),
  ...checkWordingEvidence(),
  ...sourceEvidence(dir),
  ...digestEvidence(dir),
  ...schemaEvidence(dir),
};
const expectedCases = [
  'confirmedVsCandidate',
  'documentedVsSupported',
  'missingCheckVsNotRun',
  'invalidVsUnavailableSource',
  'wrongVsAbsentDigest',
  'legacyVsUnsupportedSchema',
];
assert.deepEqual(Object.keys(cases).sort(), expectedCases.sort());
const report = {
  schemaVersion: 1,
  status: 'verified',
  evidenceCommand: 'node --disable-warning=ExperimentalWarning --experimental-strip-types tests/contract-negative-evidence.mjs',
  fixtureScope: 'synthetic contract fixtures only; no target project executed or modified',
  digestFixtureSha256: digest,
  cases,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
