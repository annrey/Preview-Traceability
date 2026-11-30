// Run after `PROFILE=debug scripts/package-portable.sh`: node tests/portable-release-smoke.mjs
// Portable smoke evidence uses synthetic demo material only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const packageDir = resolve(process.argv[2] || readFileSync('target/portable/latest-path', 'utf8').trim());
assert(existsSync(join(packageDir, 'preview-provenance')), `missing packaged binary in ${packageDir}`);
assert(existsSync(join(packageDir, 'web/dist/index.html')), `missing packaged web assets in ${packageDir}`);
assert(existsSync(join(packageDir, 'examples/demo.bundle.json')), `missing packaged demo bundle in ${packageDir}`);
assert(existsSync(join(packageDir, 'examples/demo.finding.json')), `missing packaged demo finding in ${packageDir}`);

const cleanupDirs = [];
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

const checks = {
  outsideCheckoutLaunch: false,
  frontendAssetReadback: false,
  bundleReadback: false,
  findingSave: false,
  restartReadback: false,
  missingAssetsFailClosed: false,
};

function copyPackage() {
  const parent = tempDir('preview-portable-');
  const copied = join(parent, 'package');
  cpSync(packageDir, copied, { recursive: true });
  return { parent, copied };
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

function startServer(copied, home) {
  const child = spawn(join(copied, 'preview-provenance'), [], {
    cwd: tempDir('preview-portable-cwd-'),
    env: { ...process.env, PREVIEW_TRACEABILITY_HOME: home, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return child;
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await new Promise(resolveStop => child.once('exit', resolveStop));
}

async function expectJson(response, status = 200) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  return JSON.parse(text);
}

const runtime = copyPackage();
const missingAssets = copyPackage();
let first;
let second;
try {
  const demoPath = join(runtime.copied, 'examples/demo.bundle.json');
  const findingPath = join(runtime.copied, 'examples/demo.finding.json');
  const originalDemo = readFileSync(demoPath);
  const originalDigest = createHash('sha256').update(originalDemo).digest('hex');
  writeFileSync(demoPath, Buffer.concat([originalDemo, Buffer.from(' \n')]));
  const copiedDemo = readFileSync(demoPath);
  const copiedDigest = createHash('sha256').update(copiedDemo).digest('hex');
  const findingText = readFileSync(findingPath, 'utf8').replaceAll(originalDigest, copiedDigest);
  assert.notEqual(findingText, readFileSync(findingPath, 'utf8'));
  writeFileSync(findingPath, findingText);
  const submittedFinding = JSON.parse(findingText);

  const home = tempDir('preview-portable-home-');
  first = startServer(runtime.copied, home);
  const startup = await waitForStartup(first);
  assert.equal(startup.schemaVersion, 1);
  assert.equal(startup.status, 'success');
  assert.equal(startup.command, 'serve');
  assert.equal(startup.result.status, 'listening');
  assert.equal(startup.result.mode, 'assembly-demo');
  assert.match(startup.result.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  checks.outsideCheckoutLaunch = true;
  const url = startup.result.url;

  const frontend = await fetch(`${url}/`);
  const html = await frontend.text();
  assert.equal(frontend.status, 200);
  assert(html.includes('<div id="app">'));
  assert(!html.includes('/src/main.ts'));
  const scriptMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
  assert(scriptMatch, 'built frontend HTML must reference a bundled /assets/*.js script');
  const script = await fetch(`${url}${scriptMatch[1]}`);
  assert.equal(script.status, 200);
  const scriptType = script.headers.get('content-type') || '';
  assert(scriptType.includes('javascript') || scriptType.includes('ecmascript'), scriptType);
  checks.frontendAssetReadback = true;

  const bundleResponse = await fetch(`${url}/api/bundle`);
  assert.equal(bundleResponse.status, 200);
  assert.equal(bundleResponse.headers.get('x-bundle-sha256'), copiedDigest);
  assert.equal(bundleResponse.headers.get('x-preview-mode'), 'assembly-demo');
  const bundleBytes = Buffer.from(await bundleResponse.arrayBuffer());
  assert.equal(createHash('sha256').update(bundleBytes).digest('hex'), copiedDigest);
  checks.bundleReadback = true;

  const saveResponse = await fetch(`${url}/api/findings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: readFileSync(findingPath),
  });
  const saved = await expectJson(saveResponse);
  assert.equal(saved.status, 'saved');
  assert.match(saved.findingId, /^[0-9a-f]{64}$/);
  assert.equal(saved.bundleDigest, copiedDigest);
  checks.findingSave = true;

  await stopServer(first);
  first = null;

  second = startServer(runtime.copied, home);
  const restarted = await waitForStartup(second);
  const restartedUrl = restarted.result.url;
  const detailResponse = await fetch(`${restartedUrl}/api/findings/${saved.findingId}`);
  const detail = await expectJson(detailResponse);
  assert.deepEqual(detail.finding, submittedFinding);
  assert.equal(detail.finding.anchor.objectId, 'target:cta');
  assert.equal(detail.finding.anchor.bundleSha256, copiedDigest);
  assert.equal(detail.meta.originalBundleAvailable, true);
  assert.equal(detail.bundleVerification, 'verified');
  checks.restartReadback = true;

  rmSync(join(missingAssets.copied, 'web/dist'), { recursive: true, force: true });
  const missing = spawnSync(join(missingAssets.copied, 'preview-provenance'), [], {
    cwd: tempDir('preview-portable-cwd-'),
    env: { ...process.env, PREVIEW_TRACEABILITY_HOME: tempDir('preview-portable-home-'), PORT: '0' },
    encoding: 'utf8',
    timeout: 10_000,
    killSignal: 'SIGKILL',
  });
  if (missing.status === null) {
    throw new Error(`missing-assets server did not exit before the smoke timeout: ${missing.error?.message || missing.signal || 'terminated'}`);
  }
  assert.equal(missing.status, 1, missing.stdout || missing.stderr);
  const missingEnvelope = JSON.parse(missing.stdout);
  assert.equal(missingEnvelope.schemaVersion, 1);
  assert.equal(missingEnvelope.status, 'error');
  assert.equal(missingEnvelope.error.code, 'assets_unavailable');
  checks.missingAssetsFailClosed = true;
} finally {
  if (first) await stopServer(first);
  if (second) await stopServer(second);
  for (const dir of cleanupDirs.reverse()) {
    rmSync(dir, { recursive: true, force: true });
  }
}

const failed = Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name);
if (failed.length) {
  throw new Error(`portable smoke checks failed: ${failed.join(', ')}`);
}
process.stdout.write(`${JSON.stringify({ schemaVersion: 1, status: 'verified', checks }, null, 2)}\n`);
