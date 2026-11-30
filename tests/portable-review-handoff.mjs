// Run after `PROFILE=debug scripts/package-portable.sh`.
// Repeats the synthetic review handoff on a copied portable package.
// Writes the receipt to /tmp and does not replace the launch-smoke JSON.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(new URL('..', import.meta.url).pathname);
const packageDir = resolve(process.argv[2] || readFileSync(join(repo, 'target/portable/latest-path'), 'utf8').trim());
const binaryName = 'preview-provenance';
assert(existsSync(join(packageDir, binaryName)), `missing packaged binary in ${packageDir}`);

const cleanupDirs = [];
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function copyPackage() {
  const parent = tempDir('preview-handoff-');
  const copied = join(parent, 'package');
  cpSync(packageDir, copied, { recursive: true });
  return copied;
}

function waitForStartup(child) {
  return new Promise((resolveStartup, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`server startup envelope did not arrive within 10 seconds; stdout=${stdout} stderr=${stderr}`));
    }, 10_000);
    const finish = (error, value) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolveStartup(value);
    };
    child.stdout.on('data', chunk => {
      stdout += chunk;
      try {
        finish(null, JSON.parse(stdout));
      } catch {
        // The CLI envelope is pretty-printed; keep accumulating until it is complete.
      }
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.once('error', error => finish(error));
    child.once('exit', code => {
      if (code !== null && code !== 0) {
        finish(new Error(`server exited during startup with ${code}; stdout=${stdout} stderr=${stderr}`));
      }
    });
  });
}

function startServer(copied, home, bundlePath) {
  return spawn(join(copied, binaryName), ['serve', bundlePath], {
    cwd: tempDir('preview-handoff-cwd-'),
    env: { ...process.env, PREVIEW_TRACEABILITY_HOME: home, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await new Promise(resolveStop => child.once('exit', resolveStop));
}

function cli(binary, args) {
  const result = spawnSync(binary, args, { encoding: 'utf8', timeout: 15_000 });
  let envelope;
  try {
    envelope = JSON.parse(result.stdout);
  } catch {
    throw new Error(`CLI did not return JSON (status ${result.status}): ${result.stdout}\n${result.stderr}`);
  }
  return { status: result.status, envelope };
}

function finding(snapshotId, objectId, digest) {
  return {
    schemaVersion: 1,
    anchor: { snapshotId, objectId, bundleSha256: digest },
    title: 'Portable handoff',
    reproduction: 'Select the named object and export this finding.',
    expected: 'Review resolves that object against these bundle bytes.',
    actual: 'Synthetic export for the portable release-candidate handoff.',
  };
}

const checks = {
  readyReviewVerified: false,
  draftReviewDistinct: false,
  restartReadback: false,
  restartIsNotANewOriginalRun: false,
  packageReplaceReadback: false,
  digestMismatch: false,
  unresolvedInspect: false,
};

const runtime = copyPackage();
const replacement = copyPackage();
const ordersName = 'captured-orders.bundle.json';
const ordersSource = join(repo, 'examples', ordersName);
const paritySource = join(repo, 'examples/parity.bundle.json');
const startSource = join(repo, 'examples/start-control.bundle.json');
for (const copied of [runtime, replacement]) {
  cpSync(ordersSource, join(copied, 'examples', ordersName));
  cpSync(paritySource, join(copied, 'examples/parity.bundle.json'));
  cpSync(startSource, join(copied, 'examples/start-control.bundle.json'));
}

let first;
let second;
try {
  const home = tempDir('preview-handoff-home-');
  const ordersPath = join(runtime, 'examples', ordersName);
  const ordersBytes = readFileSync(ordersPath);
  const digest = createHash('sha256').update(ordersBytes).digest('hex');
  const ready = finding('captured-orders-v1', 'target:review-ready', digest);
  const draft = finding('captured-orders-v1', 'target:review-draft', digest);
  const readyPath = join(tempDir('preview-handoff-finding-'), 'ready-finding.json');
  const draftPath = join(tempDir('preview-handoff-finding-'), 'draft-finding.json');
  writeFileSync(readyPath, JSON.stringify(ready));
  writeFileSync(draftPath, JSON.stringify(draft));

  const binary = join(runtime, binaryName);
  const readyReview = cli(binary, ['review', ordersPath, readyPath]);
  assert.equal(readyReview.status, 0, JSON.stringify(readyReview.envelope));
  assert.equal(readyReview.envelope.result.object.id, 'target:review-ready');
  assert.notEqual(readyReview.envelope.result.object.id, 'target:review-draft');
  assert.equal(readyReview.envelope.result.bundleVerification, 'verified');
  assert.equal(readyReview.envelope.result.laterReproduction.status, 'notSupplied');
  checks.readyReviewVerified = true;

  const draftReview = cli(binary, ['review', ordersPath, draftPath]);
  assert.equal(draftReview.status, 0, JSON.stringify(draftReview.envelope));
  assert.equal(draftReview.envelope.result.object.id, 'target:review-draft');
  assert.notEqual(draftReview.envelope.result.object.id, 'target:review-ready');
  checks.draftReviewDistinct = true;

  const mismatched = structuredClone(ready);
  mismatched.anchor.bundleSha256 = '0'.repeat(64);
  const mismatchPath = join(tempDir('preview-handoff-finding-'), 'mismatch-finding.json');
  writeFileSync(mismatchPath, JSON.stringify(mismatched));
  const mismatch = cli(binary, ['review', ordersPath, mismatchPath]);
  assert.equal(mismatch.status, 1, JSON.stringify(mismatch.envelope));
  assert.equal(mismatch.envelope.status, 'error');
  assert.equal(mismatch.envelope.error.code, 'bundle_digest_mismatch');
  checks.digestMismatch = true;

  const parity = cli(binary, ['inspect', join(runtime, 'examples/parity.bundle.json'), 'parity-v1', 'target:checkout']);
  assert.equal(parity.status, 0, JSON.stringify(parity.envelope));
  const unresolved = parity.envelope.result.outgoingEdges.find(edge => edge.to === 'target:orders' && edge.type === 'calls');
  assert.equal(unresolved.confirmation.state, 'unresolved');
  assert.notEqual(unresolved.confirmation.state, 'confirmed');
  checks.unresolvedInspect = true;

  const pathQuery = cli(binary, ['path', join(runtime, 'examples/start-control.bundle.json'), 'v2', 'target:start-control', 'service:launcher']);
  assert.equal(pathQuery.status, 0, JSON.stringify(pathQuery.envelope));
  assert.equal(pathQuery.envelope.result.status, 'no_path');

  first = startServer(runtime, home, ordersPath);
  const startup = await waitForStartup(first);
  assert.equal(startup.status, 'success');
  assert.equal(startup.result.mode, 'read-only');
  const url = startup.result.url;
  const saveResponse = await fetch(`${url}/api/findings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ready),
  });
  const savedText = await saveResponse.text();
  assert.equal(saveResponse.status, 200, savedText);
  const saved = JSON.parse(savedText);
  assert.equal(saved.status, 'saved');
  assert.equal(saved.bundleDigest, digest);
  await stopServer(first);
  first = null;

  second = startServer(runtime, home, ordersPath);
  const restarted = await waitForStartup(second);
  const detailResponse = await fetch(`${restarted.result.url}/api/findings/${saved.findingId}`);
  const detailText = await detailResponse.text();
  assert.equal(detailResponse.status, 200, detailText);
  const detail = JSON.parse(detailText);
  assert.equal(detail.finding.anchor.objectId, 'target:review-ready');
  assert.equal(detail.finding.anchor.bundleSha256, digest);
  assert.equal(detail.meta.originalBundleAvailable, true);
  assert.equal(detail.bundleVerification, 'verified');
  assert.equal(detail.laterReproduction.status, 'notSupplied');
  checks.restartReadback = true;
  checks.restartIsNotANewOriginalRun = true;
  await stopServer(second);
  second = null;

  const replaced = startServer(replacement, home, join(replacement, 'examples', ordersName));
  second = replaced;
  const replacedStartup = await waitForStartup(replaced);
  const replacedResponse = await fetch(`${replacedStartup.result.url}/api/findings/${saved.findingId}`);
  const replacedText = await replacedResponse.text();
  assert.equal(replacedResponse.status, 200, replacedText);
  const replacedDetail = JSON.parse(replacedText);
  assert.equal(replacedDetail.finding.anchor.objectId, 'target:review-ready');
  assert.equal(replacedDetail.finding.anchor.bundleSha256, digest);
  assert.equal(replacedDetail.bundleVerification, 'verified');
  assert.equal(replacedDetail.laterReproduction.status, 'notSupplied');
  checks.packageReplaceReadback = true;
  await stopServer(replaced);
  second = null;
} finally {
  await stopServer(first);
  await stopServer(second);
  for (const dir of cleanupDirs.reverse()) rmSync(dir, { recursive: true, force: true });
}

const failed = Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name);
const receipt = { schemaVersion: 1, status: failed.length ? 'failed' : 'verified', checks };
const receiptPath = '/tmp/portable-review-handoff.json';
writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
if (failed.length) throw new Error(`portable review handoff failed: ${failed.join(', ')}; receipt ${receiptPath}`);
process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
