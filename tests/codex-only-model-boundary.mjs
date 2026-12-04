import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'traceblueprint-model-boundary-'));
const binary = resolve('target/debug', process.platform === 'win32' ? 'preview-provenance.exe' : 'preview-provenance');
const invoke = (args) => spawnSync(binary, args, { encoding: 'utf8', timeout: 5000, cwd: base,
  env: { ...process.env, PREVIEW_TRACEABILITY_HOME: base, HF_HOME: base } });
try {
  const help = invoke(['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.doesNotMatch(JSON.parse(help.stdout).result.usage, /cache-candidate-model|map-candidates/);
  for (const args of [
    ['cache-candidate-model'],
    ['cache-candidate-model', '--cache-dir', join(base, 'cache')],
    ['map-candidates', 'never-read-artifact.json', 'v1', 'never-read-scan.json', 'v2', '--out', join(base, 'draft.json')],
  ]) {
    const result = invoke(args);
    assert.equal(result.status, 1, result.stderr);
    const response = JSON.parse(result.stdout);
    assert.equal(response.command, args[0]);
    assert.equal(response.error.code, 'unavailable');
    assert.match(response.error.message, /Codex/);
    assert.deepEqual(readdirSync(base), []);
  }
  const historical = join(base, 'historical.json');
  const edge = { from: 'visible', to: 'source', type: 'calls', inferred: true,
    mappingCandidate: {
      extractor: 'fastembed-rs', extractorVersion: '7.8.0', model: 'AllMiniLML6V2Q', modelRevision: '751bff37182d3f1213fa05d7196b954e230abad9',
      inputDigest: '0'.repeat(64), score: 0.8, path: 'src/widget.ts', symbol: 'renderWidget', matchedFields: [],
    },
  };
  const bundle = { schemaVersion: 1, versions: [{ id: 'old-v1', label: 'Historical fixture',
    nodes: [{ id: 'visible', label: 'Visible region', kind: 'target' }, { id: 'source', label: 'Source', kind: 'component' }],
    edges: [edge],
  }] };
  writeFileSync(historical, JSON.stringify(bundle));
  const validated = invoke(['validate', historical]);
  assert.equal(validated.status, 0, validated.stdout);
  const missing = invoke(['check-mapping-proof', historical, 'old-v1', 'visible']);
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).error.code, 'check_failed');
  const confirmed = invoke(['confirm', historical, 'old-v1', 'visible', 'source', '--type', 'calls']);
  assert.equal(confirmed.status, 0, confirmed.stdout);
  const valid = invoke(['check-mapping-proof', historical, 'old-v1', 'visible']);
  assert.equal(valid.status, 0, valid.stdout);
  assert.equal(JSON.parse(valid.stdout).result.confirmedCandidateSourceLinks[0].path, 'src/widget.ts');
  const graph = spawnSync('cargo', ['tree', '--locked', '--offline', '--prefix', 'none', '--edges', 'normal,build'], { encoding: 'utf8' });
  assert.equal(graph.status, 0, graph.stderr);
  assert.doesNotMatch(graph.stdout, /^(?:fastembed|hf-hub|ort|ort-sys|reqwest|ureq|tokenizers) v/m);
  console.log('Model commands are unavailable, leave no local state, and no model runtime or downloader appears in Cargo dependencies.');
} finally {
  rmSync(base, { recursive: true, force: true });
}
