// Run after `npm --prefix web ci`, `npm --prefix web run build`, and `cargo build --locked`: node tests/cli-http-parity.mjs
// One synthetic bundle exercises the CLI, the HTTP API, and the
// TypeScript query layer against the same fixture so the duplicated
// Rust/TS relation rules cannot drift unnoticed.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathGraph, sameEdge } from '../web/src/path-query.ts';
import { candidates, sourceLabel, trace } from '../web/src/graph.ts';

const binary = 'target/debug/preview-provenance';
const cliJson = args => JSON.parse(execFileSync(binary, args, { encoding: 'utf8' })).result;
const ordersBundle = 'examples/captured-orders.bundle.json';
const parityBundle = 'examples/parity.bundle.json';

async function serve(bundle, extraEnv = {}) {
  const server = spawn(binary, ['serve', bundle], { env: { ...process.env, PORT: '0', ...extraEnv } });
  const url = await new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error('Server did not start')), 10000);
    server.once('error', reject); server.once('exit', code => reject(new Error('Server exited: ' + code)));
    server.stdout.on('data', chunk => {
      text += chunk;
      const legacyMatch = text.match(/Preview available at (http:\/\/\S+)/);
      const envelopeMatch = text.match(/"url":\s*"(http:[^"]+)"/);
      const envelopeStarted = text.includes('"command": "serve"') && text.includes('"status": "listening"') && text.includes('"bundleSha256"');
      if (legacyMatch) { clearTimeout(timer); resolve(legacyMatch[1]); }
      else if (envelopeMatch && envelopeStarted) { clearTimeout(timer); resolve(envelopeMatch[1]); }
    });
  });
  return { url, kill: () => server.kill() };
}

// --- path: CLI output and HTTP JSON are identical -------------------------
{
  const { url, kill } = await serve(ordersBundle);
  try {
    for (const [from, to] of [['target:review-draft', 'service:review-draft'], ['target:review-ready', 'service:review-ready'], ['target:review-draft', 'service:review-ready']]) {
      const cli = cliJson(['path', ordersBundle, 'captured-orders-v1', from, to]);
      const response = await fetch(url + '/api/path?' + new URLSearchParams({ snapshot: 'captured-orders-v1', from, to }));
      assert.equal(response.status, 200);
      const actual = await response.json();
      assert.deepEqual(actual, cli);
      assert.equal(cli.status, from.endsWith('draft') && to.endsWith('ready') ? 'no_path' : 'found');
      if (cli.status === 'found') {
        const version = JSON.parse(readFileSync(ordersBundle, 'utf8')).versions[0];
        const edges = [{ from, to, type: 'calls' }, { from, to, type: 'calls', inferred: true }, { from, to, type: 'dependsOn' }, { from: to, to: from, type: 'calls' }];
        const graph = pathGraph({ ...version, edges }, from, 'all', actual);
        assert.deepEqual([...graph.pathNodes], [from, to]);
        assert.deepEqual(edges.filter(e => graph.pathEdges.some(path => sameEdge(e, path))), [edges[0]]);
        assert.notEqual(graph.pathEdges[0], actual.edges[0]);
      }
    }
    const bad = await fetch(url + '/api/path?' + new URLSearchParams({ snapshot: 'wrong', from: 'target:review-draft', to: 'service:review-draft' }));
    assert.equal(bad.status, 404); assert.equal((await bad.json()).error.code, 'snapshot_not_found');
    console.log('path: CLI and HTTP JSON match; unknown snapshot rejected.');
  } finally { kill(); }
}

// Scope and hop order must agree across entry points, even with a reverse edge.
{
  const dir = mkdtempSync(join(tmpdir(), 'pt-path-parity-'));
  const bundle = join(dir, 'path.bundle.json');
  writeFileSync(bundle, JSON.stringify({schemaVersion: 1, versions: [{
    id: 'v1', label: 'Review', nodes: [
      {id: 'a', label: 'Panel', kind: 'target'}, {id: 'b', label: 'Route', kind: 'service'},
      {id: 'c', label: 'Core', kind: 'service'},
    ], edges: [
      {from: 'a', to: 'b', type: 'calls', note: 'Panel to route'},
      {from: 'b', to: 'a', type: 'calls'},
      {from: 'b', to: 'c', type: 'calls', note: 'Route to core'},
    ],
  }]}));
  const { url, kill } = await serve(bundle);
  try {
    for (const [maxHops, status] of [[1, 'no_path'], [2, 'found']]) {
      const cli = cliJson(['path', bundle, 'v1', 'a', 'c', '--max-hops', String(maxHops)]);
      const response = await fetch(url + '/api/path?' + new URLSearchParams({snapshot:'v1',from:'a',to:'c',maxHops}));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), cli);
      assert.equal(cli.status, status);
      if (status === 'found') {
        assert.deepEqual(cli.nodes.map(node => node.id), ['a','b','c']);
        assert.deepEqual(cli.edges.map(edge => edge.note), ['Panel to route','Route to core']);
      }
    }
    const response = await fetch(url + '/api/path?snapshot=v1&from=a&to=c&maxHops=9');
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'invalid_query');
  } finally { kill(); }
}

// --- impact: CLI, HTTP, and the TS traversal agree on the same fixture ----
{
  const { url, kill } = await serve(parityBundle);
  try {
    const version = JSON.parse(readFileSync(parityBundle, 'utf8')).versions[0];
    const object = 'service:pricing';
    const cli = cliJson(['impact', parityBundle, 'parity-v1', object]);
    const response = await fetch(url + '/api/impact?' + new URLSearchParams({ snapshot: 'parity-v1', object }));
    assert.equal(response.status, 200);
    const http = await response.json();
    assert.deepEqual(http, cli);
    // The TS traversal mirrors the Rust BFS over confirmed logic edges.
    const seen = trace(version.edges, object, 'logic', true, 3);
    assert.deepEqual(http.items.map(i => i.id).sort(), [...seen.keys()].filter(id => id !== object).sort());
    for (const item of http.items) assert.equal(item.hops, seen.get(item.id));
    // Unconfirmed links surface as candidates, never as dependents.
    const candidateIds = candidates(version.edges, seen, 'logic', true, 3);
    assert.deepEqual(http.candidates.map(c => c.id).sort(), [...candidateIds].sort());
    assert.deepEqual([...candidateIds].sort(), ['service:legacy', 'target:checkout']);
    assert.equal(http.items.some(i => i.id === 'service:legacy'), false);
    // Error parity: unknown snapshot and unknown object.
    for (const [params, code] of [[{ snapshot: 'wrong', object }, 'snapshot_not_found'], [{ snapshot: 'parity-v1', object: 'missing' }, 'object_not_found']]) {
      const bad = await fetch(url + '/api/impact?' + new URLSearchParams(params));
      assert.equal(bad.status, 404); assert.equal((await bad.json()).error.code, code);
      const failed = spawnSync(binary, ['impact', parityBundle, params.snapshot, params.object], { encoding: 'utf8' });
      assert.notEqual(failed.status, 0);
      assert.equal(JSON.parse(failed.stdout).error.code, code);
    }
    // Path on the parity fixture covers statuses the orders bundle
    // cannot: a confirmed call, an inferred-only link, and no edge.
    for (const [from, to, status] of [
      ['target:orders', 'service:pricing', 'found'],
      ['service:legacy', 'service:pricing', 'inferred_only'],
      ['target:checkout', 'target:orders', 'inferred_only'],
      ['component:gateway', 'service:pricing', 'no_path'],
    ]) {
      const cli = cliJson(['path', parityBundle, 'parity-v1', from, to]);
      const response = await fetch(url + '/api/path?' + new URLSearchParams({ snapshot: 'parity-v1', from, to }));
      assert.equal(response.status, 200);
      const http = await response.json();
      assert.deepEqual(http, cli);
      assert.equal(cli.status, status, `${from} -> ${to}`);
    }
    console.log('impact: CLI, HTTP, and TS traversal agree; candidates and errors match.');
    console.log('path (parity fixture): found, inferred_only, and no_path match.');
  } finally { kill(); }
}

// --- index: CLI, HTTP, and the TS locator rule agree ----------------------
{
  const { url, kill } = await serve(parityBundle);
  try {
    const version = JSON.parse(readFileSync(parityBundle, 'utf8')).versions[0];
    const byId = new Map(version.nodes.map(n => [n.id, n]));
    for (const q of ['', 'pricing', 'gateway']) {
      const cliArgs = ['index', parityBundle, 'parity-v1', ...(q ? [q] : [])];
      const cli = cliJson(cliArgs);
      const response = await fetch(url + '/api/project-index?' + new URLSearchParams({ snapshot: 'parity-v1', q }));
      assert.equal(response.status, 200);
      const http = await response.json();
      assert.deepEqual(http, cli);
      // The displayed source locator follows the same rule on both ends.
      for (const item of http.items) {
        assert.equal(item.source ?? undefined, sourceLabel(byId.get(item.id)), `locator mismatch for ${item.id}`);
      }
    }
    const bad = await fetch(url + '/api/project-index?' + new URLSearchParams({ snapshot: 'wrong' }));
    assert.equal(bad.status, 404); assert.equal((await bad.json()).error.code, 'snapshot_not_found');
    console.log('index: CLI and HTTP JSON match; source locator rule agrees per item.');
  } finally { kill(); }
}

// --- review: an explicit later reproduction is compared without changing A ---
{
  const dir = mkdtempSync(join(tmpdir(), 'pt-review-parity-'));
  const digest = createHash('sha256').update(readFileSync(parityBundle)).digest('hex');
  const receipt = runId => ({
    schemaVersion: 1,
    kind: 'assembly-simulation',
    provenance: 'self-reported-workbench-observation',
    capturedAt: '2026-11-25T09:30:00.000Z',
    runId,
    snapshotId: 'parity-v1',
    core: [[0, 0]],
    installed: { id: 'B', cells: [[1, 0], [2, 0]] },
    occupied: [[0, 0], [1, 0], [2, 0]],
    observations: [
      { candidate: { id: 'A', cells: [[0, 0], [1, 0]] }, result: 'overlap', overlaps: [[0, 0]] },
      { candidate: { id: 'B', cells: [[1, 0], [2, 0]] }, result: 'placed', overlaps: [] },
    ],
  });
  const finding = runId => JSON.stringify({
    schemaVersion: 2,
    anchor: { snapshotId: 'parity-v1', objectId: 'service:pricing', runId, candidateId: 'A', bundleSha256: digest },
    runReceipt: receipt(runId),
    title: 'Receipt finding',
    reproduction: 'run',
    expected: 'visible',
    actual: 'hidden',
  });
  const aPath = join(dir, 'a.json');
  const bPath = join(dir, 'b.json');
  writeFileSync(aPath, finding('run-a'));
  writeFileSync(bPath, finding('run-b'));
  const report = cliJson(['review', parityBundle, aPath, '--reproduction', bPath]);
  assert.equal(report.runtimeEvidence.status, 'selfReportedConsistent');
  assert.deepEqual(report.laterReproduction.status, 'supplied');
  assert.equal(report.laterReproduction.runId, 'run-b');
  const alone = cliJson(['review', parityBundle, aPath]);
  assert.equal(alone.laterReproduction.status, 'notSupplied');
  const missingReproduction = cliJson(['review', parityBundle, aPath, '--reproduction', join(dir, 'missing.json')]);
  assert.equal(missingReproduction.runtimeEvidence.status, 'selfReportedConsistent');
  assert.equal(missingReproduction.laterReproduction.status, 'notComparable');
  assert.match(missingReproduction.laterReproduction.reason, /could not be read/);

  const { url, kill } = await serve(parityBundle, { PREVIEW_TRACEABILITY_HOME: join(dir, 'store') });
  try {
    const save = async path => {
      const body = readFileSync(path, 'utf8');
      const response = await fetch(url + '/api/findings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      assert.equal(response.status, 200);
      const acknowledgement = await response.json();
      assert.equal(acknowledgement.status, 'saved');
      return acknowledgement.findingId;
    };
    const aId = await save(aPath);
    const bId = await save(bPath);
    const compared = await (await fetch(url + '/api/findings/' + aId + '?' + new URLSearchParams({ reproduction: bId }))).json();
    assert.deepEqual(compared.runtimeEvidence, report.runtimeEvidence);
    assert.deepEqual(compared.laterReproduction, report.laterReproduction);
    assert.equal(compared.runtimeEvidence.status, 'selfReportedConsistent');
    assert.equal(compared.runtimeEvidence.runId, 'run-a');
    assert.equal(compared.laterReproduction.status, 'supplied');
    assert.equal(compared.laterReproduction.runId, 'run-b');
    const aloneHttp = await (await fetch(url + '/api/findings/' + aId)).json();
    assert.deepEqual(aloneHttp.runtimeEvidence, report.runtimeEvidence);
    assert.equal(aloneHttp.laterReproduction.status, 'notSupplied');
  } finally { kill(); }
  console.log('review: CLI and HTTP agree on receipt evidence and explicit later reproduction.');
}

// Equal snapshot/object IDs do not make unrelated bundles a shared board.
{
  const dir = mkdtempSync(join(tmpdir(), 'pt-board-isolation-'));
  const root = join(dir, 'store');
  mkdirSync(join(root, 'bundles'), { recursive: true });
  const note = text => ({
    schemaVersion: 1,
    notes: [{snapshotId:'capture-v1',objectId:'target:region-1',text,status:'handled'}],
  });
  const legacy = JSON.stringify(note('legacy'));
  writeFileSync(join(root, 'board.json'), legacy);
  const makeBundle = label => JSON.stringify({schemaVersion: 1, versions: [{
    id:'capture-v1',label,nodes:[{id:'target:region-1',label,kind:'target'}],edges:[],
  }]});
  const bytesA = makeBundle('Capture A'), bytesB = makeBundle('Capture B');
  const digestA = createHash('sha256').update(bytesA).digest('hex');
  const digestB = createHash('sha256').update(bytesB).digest('hex');
  const a = join(dir, 'a.json'), b = join(dir, 'b.json');
  writeFileSync(a, bytesA);
  writeFileSync(b, bytesB);
  const put = (url, digest, body, etag) => fetch(`${url}/api/board/${digest}`, {
    method:'PUT',headers:{'Content-Type':'application/json', ...(etag ? {'If-Match': etag} : {})},body:JSON.stringify(body),
  });
  const get = (url, digest) => fetch(`${url}/api/board/${digest}`);
  const first = await serve(a, { PREVIEW_TRACEABILITY_HOME: root });
  try {
    assert.equal((await fetch(`${first.url}/api/board`)).status, 404);
    assert.deepEqual(await (await get(first.url, digestA)).json(), {schemaVersion:1,notes:[]});
    assert.deepEqual(await (await fetch(`${first.url}/api/board/${digestA}/legacy`)).json(), note('legacy'));
    assert.equal((await fetch(`${first.url}/api/board/${digestB}/legacy`)).status, 404);
    assert.equal((await fetch(`${first.url}/api/board/${digestA}/legacy`, { method: 'PUT' })).status, 405);
    const original = (await get(first.url, digestA)).headers.get('etag');
    assert.equal((await put(first.url, digestA, note('unconditional'))).status, 428);
    // Two server processes with one store must not both accept the same base.
    const peer = await serve(a, { PREVIEW_TRACEABILITY_HOME: root });
    try {
      const both = await Promise.all([first, peer].map(server => put(server.url, digestA.toUpperCase(), note('A only'), original)));
      assert.deepEqual(both.map(response => response.status).sort(), [200, 412]);
      assert.deepEqual(await (await get(peer.url, digestA)).json(), note('A only'));
      assert.equal((await put(peer.url, digestA, note('stale'), original)).status, 412);
    } finally { peer.kill(); }
    assert.equal((await get(first.url, 'unbound')).status, 400);
    assert.equal((await put(first.url, digestB, note('wrong owner'))).status, 404);
  } finally { first.kill(); }
  const second = await serve(b, { PREVIEW_TRACEABILITY_HOME: root });
  try {
    assert.deepEqual(await (await get(second.url, digestB)).json(), {schemaVersion:1,notes:[]});
    const etagB = (await get(second.url, digestB)).headers.get('etag');
    assert.equal((await put(second.url, digestB, note('B only'), etagB)).status, 200);
    assert.equal((await get(second.url, digestA)).status, 404);
    // A corrupt archive never grants access to the board under its filename.
    writeFileSync(join(root, 'bundles', `${digestA}.json`), bytesB);
    assert.equal((await get(second.url, digestA)).status, 409);
    writeFileSync(join(root, 'bundles', `${digestA}.json`), bytesA);
    assert.deepEqual(await (await get(second.url, digestA)).json(), note('A only'));
    assert.deepEqual(await (await get(second.url, digestB)).json(), note('B only'));
    assert.equal(readFileSync(join(root, 'board.json'), 'utf8'), legacy);
  } finally { second.kill(); }
  console.log('board: live and archived notes are digest-scoped; foreign/invalid boards are rejected and legacy is untouched.');
}
