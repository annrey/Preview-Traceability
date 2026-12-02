// Run after `cargo build --locked`: node tests/cli-output-envelope.mjs
// Contract test for the versioned CLI output envelope. Fixtures are synthetic.
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const binary = 'target/debug/preview-provenance';
const bundlePath = 'examples/parity.bundle.json';
const digest = createHash('sha256').update(readFileSync(bundlePath)).digest('hex');

function run(args) {
  const proc = spawnSync(binary, args, { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
  if (proc.status === null) {
    throw new Error(`CLI did not exit before the contract timeout: ${proc.error?.message || proc.signal || 'terminated'}`);
  }
  return proc;
}
function envelope(args) {
  const proc = run(args);
  assert.ifError(proc.error);
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  const parsed = JSON.parse(proc.stdout);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.status, 'success');
  assert.equal(parsed.error, undefined);
  return parsed;
}
function failure(args, code) {
  const proc = run(args);
  assert.ifError(proc.error);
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
  assert.equal(out.result.status, 'valid');
  assert.deepEqual(out.result.schema, { inputVersion: '1', compatibility: 'legacy-v1', currentVersion: '1.0.0' });
  assert.equal(out.result.sourceResolution.status, 'notChecked');
  assert.equal(out.result.sourceResolution.revisionChecked, false);
  assert.deepEqual(out.result.sourceResolution.counts, {
    total: 1,
    resolved: 0,
    staleRevision: 0,
    missingSource: 0,
    symbolNotFound: 0,
    ambiguousSymbol: 0,
    invalidReference: 0,
    notChecked: 1,
  });
  assert.equal(out.result.sourceResolution.references[0].status, 'notChecked');
}

{
  const dir = mkdtempSync(join(tmpdir(), 'pt-cli-schema-current-'));
  const currentPath = join(dir, 'current.json');
  const current = JSON.parse(readFileSync(bundlePath));
  current.schemaVersion = '1.0.0';
  writeFileSync(currentPath, JSON.stringify(current));
  const out = envelope(['validate', currentPath]);
  assert.equal(out.result.status, 'valid');
  assert.deepEqual(out.result.schema, { inputVersion: '1.0.0', compatibility: 'current', currentVersion: '1.0.0' });
  assert.equal(out.result.sourceResolution.status, 'notChecked');
}

{
  const dir = mkdtempSync(join(tmpdir(), 'pt-cli-source-resolution-'));
  writeFileSync(join(dir, 'gateway.ts'), 'export function route() { return true; }\n');
  const resolvedBundlePath = join(dir, 'resolved.bundle.json');
  const resolvedBundle = JSON.parse(readFileSync(bundlePath));
  resolvedBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].path = 'gateway.ts';
  resolvedBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].revision = 'rev-a';
  writeFileSync(resolvedBundlePath, JSON.stringify(resolvedBundle));

  const resolved = envelope(['validate', resolvedBundlePath, '--source-root', dir, '--source-revision', 'rev-a']).result.sourceResolution;
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.revisionChecked, true);
  assert.equal(resolved.counts.resolved, 1);
  assert.equal(resolved.references[0].status, 'resolved');

  const stale = envelope(['validate', resolvedBundlePath, '--source-root', dir, '--source-revision', 'rev-b']).result.sourceResolution;
  assert.equal(stale.status, 'issuesFound');
  assert.equal(stale.counts.staleRevision, 1);
  assert.equal(stale.references[0].status, 'staleRevision');

  const noRevisionPath = join(dir, 'no-revision.bundle.json');
  const noRevision = JSON.parse(readFileSync(resolvedBundlePath));
  delete noRevision.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].revision;
  writeFileSync(noRevisionPath, JSON.stringify(noRevision));
  const missingRevision = envelope(['validate', noRevisionPath, '--source-root', dir, '--source-revision', 'rev-a']).result.sourceResolution;
  assert.equal(missingRevision.counts.staleRevision, 1);
  assert.equal(missingRevision.references[0].status, 'staleRevision');
  assert.match(missingRevision.references[0].reason, /<missing>/);

  const missingSymbolPath = join(dir, 'missing-symbol.bundle.json');
  const missingSymbol = JSON.parse(readFileSync(resolvedBundlePath));
  missingSymbol.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].symbol = 'absent';
  delete missingSymbol.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].revision;
  writeFileSync(missingSymbolPath, JSON.stringify(missingSymbol));
  const symbol = envelope(['validate', missingSymbolPath, '--source-root', dir]).result.sourceResolution;
  assert.equal(symbol.status, 'issuesFound');
  assert.equal(symbol.counts.symbolNotFound, 1);
  assert.equal(symbol.references[0].status, 'symbolNotFound');

  const missingFilePath = join(dir, 'missing-file.bundle.json');
  const missingFile = JSON.parse(readFileSync(resolvedBundlePath));
  missingFile.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].path = 'absent.ts';
  writeFileSync(missingFilePath, JSON.stringify(missingFile));
  const missing = envelope(['validate', missingFilePath, '--source-root', dir]).result.sourceResolution;
  assert.equal(missing.counts.missingSource, 1);
  assert.equal(missing.references[0].status, 'missingSource');

  const invalidPathBundlePath = join(dir, 'invalid-path.bundle.json');
  const invalidPathBundle = JSON.parse(readFileSync(resolvedBundlePath));
  invalidPathBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].path = '../outside.ts';
  writeFileSync(invalidPathBundlePath, JSON.stringify(invalidPathBundle));
  const invalid = envelope(['validate', invalidPathBundlePath, '--source-root', dir]).result.sourceResolution;
  assert.equal(invalid.counts.invalidReference, 1);
  assert.equal(invalid.references[0].status, 'invalidReference');

  const outsideDir = mkdtempSync(join(tmpdir(), 'pt-cli-source-outside-'));
  writeFileSync(join(outsideDir, 'outside.ts'), 'export function route() { return false; }\n');
  symlinkSync(join(outsideDir, 'outside.ts'), join(dir, 'linked.ts'));
  const symlinkBundlePath = join(dir, 'symlink.bundle.json');
  const symlinkBundle = JSON.parse(readFileSync(resolvedBundlePath));
  symlinkBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0].path = 'linked.ts';
  writeFileSync(symlinkBundlePath, JSON.stringify(symlinkBundle));
  const escaped = envelope(['validate', symlinkBundlePath, '--source-root', dir]).result.sourceResolution;
  assert.equal(escaped.counts.invalidReference, 1);
  assert.equal(escaped.references[0].status, 'invalidReference');
  assert.match(escaped.references[0].reason, /outside the selected source root/);

  writeFileSync(join(dir, 'broken.ts'), 'export function route( {\n');
  const brokenBundlePath = join(dir, 'broken.bundle.json');
  const brokenBundle = JSON.parse(readFileSync(resolvedBundlePath));
  const brokenLink = brokenBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0];
  brokenLink.path = 'broken.ts';
  delete brokenLink.revision;
  writeFileSync(brokenBundlePath, JSON.stringify(brokenBundle));
  const unparseable = envelope(['validate', brokenBundlePath, '--source-root', dir]).result.sourceResolution;
  assert.equal(unparseable.counts.invalidReference, 1);
  assert.equal(unparseable.references[0].status, 'invalidReference');
  assert.match(unparseable.references[0].reason, /cannot be completely parsed/);

  writeFileSync(join(dir, 'extensionless'), 'function route() { return true; }\n');
  const extensionlessBundlePath = join(dir, 'extensionless.bundle.json');
  const extensionlessBundle = JSON.parse(readFileSync(resolvedBundlePath));
  const extensionlessLink = extensionlessBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0];
  extensionlessLink.path = 'extensionless';
  extensionlessLink.language = 'javascript';
  delete extensionlessLink.revision;
  writeFileSync(extensionlessBundlePath, JSON.stringify(extensionlessBundle));
  const extensionless = envelope(['validate', extensionlessBundlePath, '--source-root', dir]).result.sourceResolution;
  assert.equal(extensionless.counts.resolved, 1);
  assert.equal(extensionless.references[0].status, 'resolved');

  writeFileSync(join(dir, 'lib.rs'), 'pub fn route() {}\n');
  const rustBundlePath = join(dir, 'rust.bundle.json');
  const rustBundle = JSON.parse(readFileSync(resolvedBundlePath));
  const rustLink = rustBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0];
  rustLink.path = 'lib.rs';
  rustLink.language = 'rust';
  delete rustLink.revision;
  writeFileSync(rustBundlePath, JSON.stringify(rustBundle));
  const rustResult = () => envelope(['validate', rustBundlePath, '--source-root', dir]).result;
  assert.equal(rustResult().sourceResolution.references[0].status, 'resolved');
  writeFileSync(join(dir, 'lib.rs'), 'fn caller() { route(); } // fn route() {}\n');
  assert.equal(rustResult().status, 'valid');
  assert.equal(rustResult().sourceResolution.references[0].status, 'symbolNotFound');
  writeFileSync(join(dir, 'lib.rs'), 'struct Gateway; impl Gateway { fn route(&self) {} }\n');
  assert.equal(rustResult().sourceResolution.references[0].status, 'resolved');
  writeFileSync(join(dir, 'lib.rs'), 'mod one { fn route() {} } mod two { fn route() {} }\n');
  assert.equal(rustResult().sourceResolution.references[0].status, 'ambiguousSymbol');
  writeFileSync(join(dir, 'lib.rs'), 'fn route( {\n');
  assert.equal(rustResult().sourceResolution.references[0].status, 'invalidReference');
  rustLink.language = 'unknown-language';
  writeFileSync(rustBundlePath, JSON.stringify(rustBundle));
  assert.equal(rustResult().sourceResolution.references[0].status, 'notChecked');

  if (process.platform !== 'win32') {
    execFileSync('mkfifo', [join(dir, 'pipe.ts')]);
    const pipeBundlePath = join(dir, 'pipe.bundle.json');
    const pipeBundle = JSON.parse(readFileSync(resolvedBundlePath));
    const pipeLink = pipeBundle.versions[0].nodes.find(node => node.id === 'component:gateway').codeLinks[0];
    pipeLink.path = 'pipe.ts';
    delete pipeLink.revision;
    writeFileSync(pipeBundlePath, JSON.stringify(pipeBundle));
    const pipe = envelope(['validate', pipeBundlePath, '--source-root', dir]).result.sourceResolution;
    assert.equal(pipe.counts.missingSource, 1);
    assert.equal(pipe.references[0].status, 'missingSource');
    assert.match(pipe.references[0].reason, /not a file/);
  }

  assert.equal(failure(['validate', resolvedBundlePath, '--source-revision', 'rev-a'], 'invalid_usage').command, 'validate');
}

{
  const dir = mkdtempSync(join(tmpdir(), 'pt-cli-migrate-'));
  const outputPath = join(dir, 'migrated.json');
  const out = envelope(['migrate', bundlePath, outputPath]);
  assert.equal(out.command, 'migrate');
  assert.equal(out.result.status, 'migrated');
  assert.equal(out.result.fromVersion, '1');
  assert.equal(out.result.toVersion, '1.0.0');
  const migrated = JSON.parse(readFileSync(outputPath));
  assert.equal(migrated.schemaVersion, '1.0.0');
  assert.equal(migrated.versions.length, JSON.parse(readFileSync(bundlePath)).versions.length);
  assert.deepEqual(envelope(['validate', outputPath]).result.schema, {
    inputVersion: '1.0.0', compatibility: 'current', currentVersion: '1.0.0',
  });

  const existingPath = join(dir, 'existing.json');
  writeFileSync(existingPath, 'sentinel');
  const conflict = failure(['migrate', bundlePath, existingPath], 'conflict');
  assert.equal(conflict.command, 'migrate');
  assert.equal(readFileSync(existingPath, 'utf8'), 'sentinel');

  const currentInput = join(dir, 'current-input.json');
  writeFileSync(currentInput, JSON.stringify(migrated));
  const already = failure(['migrate', currentInput, join(dir, 'unused.json')], 'invalid_input');
  assert.match(already.error.message, /already semver/);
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
  const incompletePair = failure(['import', 'codex', 'examples/adapters/codex-exec.jsonl', '--bundle', 'examples/captured-orders.bundle.json'], 'invalid_usage');
  assert.equal(incompletePair.command, 'import');
  assert.match(incompletePair.error.message, /--bundle bundle\.json --snapshot id/);
  assert.equal(
    failure(['import', 'codex', 'examples/adapters/codex-exec.jsonl', '--snapshot', 'captured-orders-v1'], 'invalid_usage').command,
    'import',
  );
}

{
  const input = 'examples/adapters/codex-exec.jsonl';
  const unmapped = envelope(['import', 'codex', input]).result;
  const original = unmapped.records[0];
  const dir = mkdtempSync(join(tmpdir(), 'pt-cli-import-target-'));
  const sidecar = join(dir, 'map.json');
  writeFileSync(sidecar, JSON.stringify({
    schemaVersion: 1,
    map: {
      [original.id]: 'target:review-draft',
      [`line:${original.source.line}`]: 'service:review-draft',
    },
  }));
  const out = envelope([
    'import', 'codex', input,
    '--map', sidecar,
    '--bundle', 'examples/captured-orders.bundle.json',
    '--snapshot', 'captured-orders-v1',
  ]).result;
  const record = out.records.find(item => item.id === original.id);
  assert.equal(record.objectId, 'target:review-draft');
  assert.equal(record.mapping.basis.kind, 'record');
  assert.deepEqual(record.mapping.candidates.map(candidate => candidate.kind), ['record', 'line']);
  assert.deepEqual(record.mapping.conflicts.map(candidate => candidate.objectId), ['service:review-draft']);
  assert.equal(record.mapping.target.status, 'present');
  assert.equal(record.mapping.target.snapshot, 'captured-orders-v1');
  assert.equal(record.mapping.target.bundleSha256, createHash('sha256').update(readFileSync('examples/captured-orders.bundle.json')).digest('hex'));
  assert.equal(record.mapping.confirmation, 'unconfirmed');

  writeFileSync(sidecar, JSON.stringify({ schemaVersion: 1, map: { [original.id]: 'target:missing' } }));
  const missing = envelope([
    'import', 'codex', input,
    '--map', sidecar,
    '--bundle', 'examples/captured-orders.bundle.json',
    '--snapshot', 'captured-orders-v1',
  ]).result.records.find(item => item.id === original.id);
  assert.equal(missing.objectId, 'target:missing');
  assert.equal(missing.mapping.target.status, 'missing');
  assert.equal(missing.mapping.confirmation, 'unconfirmed');
  assert.equal(
    failure([
      'import', 'codex', input,
      '--bundle', 'examples/captured-orders.bundle.json',
      '--snapshot', 'missing-snapshot',
    ], 'invalid_input').command,
    'import',
  );

  const trickyMissingSnapshot = 'missing over the 64-byte limit';
  assert.equal(
    failure([
      'import', 'codex', input,
      '--bundle', 'examples/captured-orders.bundle.json',
      '--snapshot', trickyMissingSnapshot,
    ], 'invalid_input').command,
    'import',
  );
  const trickyInvalidTarget = join(dir, 'invalid over the 64-byte limit.bundle.json');
  writeFileSync(trickyInvalidTarget, '{"schemaVersion":1,"versions":[]}');
  assert.equal(
    failure([
      'import', 'codex', input,
      '--bundle', trickyInvalidTarget,
      '--snapshot', 'captured-orders-v1',
    ], 'invalid_bundle').command,
    'import',
  );

  const invalidTarget = join(dir, 'invalid-target.bundle.json');
  writeFileSync(invalidTarget, '{"schemaVersion":1,"versions":[]}');
  assert.equal(
    failure([
      'import', 'codex', input,
      '--bundle', invalidTarget,
      '--snapshot', 'captured-orders-v1',
    ], 'invalid_bundle').command,
    'import',
  );

  const oversized = join(dir, 'oversized.bundle.json');
  writeFileSync(oversized, '');
  truncateSync(oversized, 256 * 1024 * 1024 + 1);
  assert.equal(
    failure([
      'import', 'codex', input,
      '--bundle', oversized,
      '--snapshot', 'captured-orders-v1',
    ], 'input_too_large').command,
    'import',
  );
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
  assert.equal(out.result.schemaVersion, '1.0.0');
  assert.ok(out.warnings.some(warning => warning.includes('node id would exceed 128 characters')));
  assert.equal(proc.stderr, '', 'scan warnings stay structured in envelope mode');

  const legacy = run(['--output-format', 'legacy', 'scan', dir, 'scan']);
  assert.equal(legacy.status, 0);
  assert.equal(JSON.parse(legacy.stdout).schemaVersion, '1.0.0');
  assert.match(legacy.stderr, /scan: skipped /);
}

console.log('cli output envelope: success, failure, legacy escape, import mapping targets, and scan warnings match the contract.');

{
  const dir = mkdtempSync(join(tmpdir(), 'pt-cli-missing-assets-'));
  const copiedBinary = join(dir, 'preview-provenance');
  const copiedBundle = join(dir, 'bundle.json');
  copyFileSync(binary, copiedBinary);
  copyFileSync(bundlePath, copiedBundle);
  const proc = spawnSync(copiedBinary, ['serve', copiedBundle], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
  if (proc.status === null) {
    throw new Error(`serve without portable assets did not exit before the contract timeout: ${proc.error?.message || proc.signal || 'terminated'}`);
  }
  assert.equal(proc.status, 1);
  const out = JSON.parse(proc.stdout);
  assert.equal(out.schemaVersion, 1);
  assert.equal(out.status, 'error');
  assert.equal(out.error.code, 'assets_unavailable');
  assert.equal(out.result, undefined);
}
