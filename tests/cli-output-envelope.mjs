// Run after `cargo build --locked`: node tests/cli-output-envelope.mjs
// Contract test for the versioned CLI output envelope. Fixtures are synthetic.
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const binary = 'target/debug/preview-provenance';
const bundlePath = 'examples/parity.bundle.json';
const digest = createHash('sha256').update(readFileSync(bundlePath)).digest('hex');

function run(args) {
  return spawnSync(binary, args, { encoding: 'utf8' });
}
function envelope(args) {
  const proc = run(args);
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.status, 'success');
  assert.equal(parsed.error, undefined);
  return parsed;
}
function failure(args, code) {
  const proc = run(args);
  assert.notEqual(proc.status, 0, 'command must fail');
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.status, 'error');
  assert.equal(parsed.error.code, code);
  assert.equal(parsed.result, undefined);
  return parsed;
}
function finding(objectId, bundleDigest = digest) {
  return JSON.stringify({
    schemaVersion: 2,
    anchor: { snapshotId: 'parity-v1', objectId, runId: 'run-a', candidateId: 'A', bundleSha256: bundleDigest },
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
  });
}

{
  const out = envelope(['validate', bundlePath]);
  assert.equal(out.command, 'validate');
  assert.deepEqual(out.result, { status: 'valid' });
}

{
  const out = envelope(['--help']);
  assert.equal(out.command, 'help');
  assert.match(out.result.usage, /preview-provenance/);
}

{
  const out = failure(['validate', join(tmpdir(), 'missing-preview-traceability-bundle.json')], 'input_unreadable');
  assert.equal(out.command, 'validate');
}

{
  for (const args of [['validate'], ['cache-candidate-model', '--bad-usage']]) {
    const proc = run(args);
    assert.notEqual(proc.status, 0);
    const out = JSON.parse(proc.stdout);
    assert.equal(out.status, 'error');
    assert.equal(out.error.code, 'invalid_usage');
  }
}

{
  const dir = mkdtempSync(join(tmpdir(), 'pt-cli-envelope-'));
  const invalidPath = join(dir, 'invalid.json');
  writeFileSync(invalidPath, '{"schemaVersion":1,"versions":[]}');
  assert.equal(failure(['validate', invalidPath], 'invalid_bundle').command, 'validate');

  const mismatched = join(dir, 'mismatched.json');
  writeFileSync(mismatched, finding('service:pricing', '0'.repeat(64)));
  assert.equal(failure(['review', bundlePath, mismatched], 'bundle_digest_mismatch').command, 'review');

  const missingAnchor = join(dir, 'missing-anchor.json');
  writeFileSync(missingAnchor, finding('missing:object'));
  assert.equal(failure(['review', bundlePath, missingAnchor], 'anchor_not_found').command, 'review');
}

{
  assert.equal(failure(['import', 'codex', join(tmpdir(), 'missing-import.jsonl')], 'input_unreadable').command, 'import');
  assert.equal(failure(['import'], 'invalid_usage').command, 'import');
}

{
  const legacy = run(['--output-format', 'legacy', 'validate', bundlePath]);
  assert.equal(legacy.status, 0);
  assert.equal(legacy.stdout, 'Valid bundle\n');
  const misplaced = run(['validate', '--output-format', 'legacy', bundlePath]);
  assert.notEqual(misplaced.status, 0);
  assert.equal(JSON.parse(misplaced.stdout).error.code, 'invalid_usage');
}

{
  const dir = mkdtempSync(join(tmpdir(), 'pt-cli-scan-warning-'));
  writeFileSync(join(dir, 'valid.ts'), 'export const valid = true;\n');
  writeFileSync(join(dir, `${'very-long-name-'.repeat(12)}.ts`), 'export const skipped = true;\n');
  const proc = run(['scan', dir, 'scan']);
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  const out = JSON.parse(proc.stdout);
  assert.equal(out.status, 'success');
  assert.equal(out.command, 'scan');
  assert.equal(out.result.schemaVersion, 1);
  assert.ok(out.warnings.some(warning => warning.includes('node id would exceed 128 characters')));
  assert.equal(proc.stderr, '', 'scan warnings stay structured in envelope mode');

  const legacy = run(['--output-format', 'legacy', 'scan', dir, 'scan']);
  assert.equal(legacy.status, 0);
  assert.equal(JSON.parse(legacy.stdout).schemaVersion, 1);
  assert.match(legacy.stderr, /scan: skipped /);
}

console.log('cli output envelope: success, failure, legacy escape, and scan warnings match the contract.');
