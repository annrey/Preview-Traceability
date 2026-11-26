# Local Candidate Ranker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** implement the local small-model candidate-mapping prototype from `docs/local-model-candidate-mapping.md` with measurable synthetic precision and explicit unresolved/stale negative outcomes.

**Architecture:** add a Rust candidate-mapping module that extracts bounded artifact/source sketches, ranks them with FastEmbed `AllMiniLML6V2Q`, and writes only `inferred` candidate edges into a draft bundle emitted on stdout. A separate cache command performs the one explicit model download; mapping loads cached files through fastembed’s user-defined local loader so generation itself has no hub download path. Synthetic acceptance is a Node script that runs the CLI, computes precision@3 (correct suggestions / returned suggestions) and hit-rate@3 against hand-confirmed synthetic expectations, and checks same-label, renamed-file, wrong-revision, and trust-boundary behavior.

**Tech Stack:** Rust, serde_json, sha2, FastEmbed 7.8 (`onnx`, `hf-hub-rustls-tls`, `ort-download-binaries-rustls-tls`, `onig`), existing scan/bundle validation and confirmation lifecycle, Node acceptance script.

**Spec:** `docs/local-model-candidate-mapping.md`; boundary: `docs/mapping-contract.md`; milestone row: `docs/rpd.md`.

## Global Constraints

- No target execution, target modification, vector store, graph database, persistent memory, fine-tuning, vision-language requirement, automatic confirmation, or bulk confirmation default.
- Every model-generated edge carries `inferred` plus extractor provenance; ambiguous endpoints stay `unresolved`; revision mismatches stay `stale` or invalid rather than confidently wrong.
- Generation runs locally with no network calls. `cache-candidate-model` is the only explicit network/download step; `map-candidates` refuses missing cache rather than downloading.
- Tests and examples use synthetic material only.
- CLI stdout for `map-candidates` must be a valid bundle JSON that `validate` accepts.
- Rust validation already treats unknown edge metadata as tolerated adapter data; candidate provenance uses one namespaced object, `mappingCandidate`, with bounded scalar/array values.

## Review Focus

- Missing model cache: `map-candidates` must fail with a cache command instruction and must not silently download.
- Same visible label on two targets: context must be part of the object sketch; equal/near-equal top scores must produce unresolved candidates rather than a silent choice.
- Wrong revision on a source `codeLinks[].revision`: a candidate edge, if emitted for reviewer visibility, must carry `confirmation.state = "stale"`; it must never be a clear candidate.
- Renamed source file: loss of matching symbol/text must leave the object unresolved rather than inventing a high-confidence mapping.
- Candidate metadata must be visible in the draft but must not alter confirmed traversal: impact/path/review keep inferred or unresolved/stale links out of confirmed evidence.

---

### Task 1: Candidate sketch extraction and ranking core

**Files:**
- Create: `src/candidates.rs`
- Modify: `src/main.rs` (`mod candidates;`)

**Interfaces:**
- Produces:
  - `pub struct ArtifactObject { node_id, label, context_label, description }` (owned `String`/optional strings as appropriate)
  - `pub struct SourceSymbol { node_id, label, context_label, description, path, symbol, language, revision }`
  - `pub struct RankedCandidate { object_id, source_node_id, path, symbol, revision, score: f32, matched_fields: Vec<String> }`
  - `pub trait Embedder { fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String>; }`
  - `pub fn artifact_objects(bundle: &Value, snapshot: &str) -> Result<Vec<ArtifactObject>, String>`
  - `pub fn source_symbols(bundle: &Value, snapshot: &str) -> Result<Vec<SourceSymbol>, String>`
  - `pub fn canonical_input_digest(artifacts: &[ArtifactObject], sources: &[SourceSymbol]) -> String`
  - `pub fn rank_candidates(embedder: &mut impl Embedder, artifacts: &[ArtifactObject], sources: &[SourceSymbol], top: usize) -> Result<Vec<RankedCandidate>, String>`

- [ ] **Step 1: Write failing unit tests in `src/candidates.rs`**
  - hotspot-backed objects use `label`, `contextLabel`, and `description`; if capture hotspots exist, only hotspot target nodes are artifact inputs;
  - source extraction reads scan-node `codeLinks` and keeps path/symbol/language/revision;
  - digest is stable across input ordering and changes when a visible label or symbol changes;
  - a scripted embedder ranks exact controlled vectors by cosine similarity, emits per-object top N, and reports token-overlap matched fields without treating model confidence as confirmation.

- [ ] **Step 2: Run test to verify it fails**
  - `cargo test candidates --locked` fails because the module/types do not exist.

- [ ] **Step 3: Implement `src/candidates.rs`**
  - Keep sketches bounded and single-line where possible; sort inputs before digesting.
  - Build object text from label/context/description and source text from label/context/path/symbol/language; do not include node IDs in the semantic text except as metadata.
  - Compute cosine defensively (zero vectors score 0). `matched_fields` is deterministic token overlap evidence such as `label↔symbol`, not a confirmation basis.

- [ ] **Step 4: Run test to verify it passes**
  - `cargo test candidates --locked` passes.

- [ ] **Step 5: Commit**
  - `git add src/candidates.rs src/main.rs && git commit -m "add candidate ranking core"`

### Task 2: FastEmbed model integration and explicit cache boundary

**Files:**
- Modify: `Cargo.toml`, `src/candidates.rs`, `src/main.rs`, `README.md` or focused docs as needed.

**Interfaces:**
- Consumes Task 1 `Embedder` and `rank_candidates`.
- Produces:
  - `pub struct FastEmbedder { model: fastembed::TextEmbedding, model_name: &'static str, extractor_version: &'static str }`
  - `pub fn fastembedder(cache_dir: &Path) -> Result<FastEmbedder, String>`; caller must set offline mode before calling for mapping.
  - CLI: `preview-provenance cache-candidate-model [--cache-dir <dir>]`
  - shared cache default: `<PREVIEW_TRACEABILITY_HOME or ~/.preview-traceability>/models/fastembed`

- [ ] **Step 1: Write failing tests**
  - cache path resolution honors `PREVIEW_TRACEABILITY_HOME` and explicit `--cache-dir`;
  - an offline mapping load with an empty temp cache returns an error naming `cache-candidate-model` rather than attempting a download (integration test may invoke the CLI once dependency exists);
  - CLI usage names both new commands.

- [ ] **Step 2: Run test to verify it fails**
  - `cargo test candidate_model --locked` fails.

- [ ] **Step 3: Add FastEmbed dependency and implement**
  - Use `fastembed = { version = "7.8.0", default-features = false, features = ["onnx", "hf-hub-rustls-tls", "ort-download-binaries-rustls-tls", "onig"] }`.
  - Use `EmbeddingModel::AllMiniLML6V2Q` and `TextInitOptions::new(...).with_cache_dir(cache_dir)`.
  - `cache-candidate-model` intentionally allows the hf-hub download and prints machine-readable JSON `{status:"cached",model,cacheDir}`.
  - `map-candidates` sets `HF_HUB_OFFLINE=1` before constructing the embedder; missing cache errors tell the user to run `cache-candidate-model` first.

- [ ] **Step 4: Verify compile and focused tests**
  - `cargo test candidate_model --locked` and `cargo check --locked` pass.

- [ ] **Step 5: Manually verify the real model boundary**
  - Remove temp cache; `map-candidates` fails with cache instruction.
  - Run `cache-candidate-model --cache-dir /tmp/pt-fastembed`; then run a small embed/rank smoke command with network disabled or `HF_HUB_OFFLINE=1` externally and record output.

- [ ] **Step 6: Commit**
  - `git add Cargo.toml Cargo.lock src/candidates.rs src/main.rs README.md && git commit -m "integrate cached local embedding model"`

### Task 3: Draft bundle generation and `map-candidates` CLI

**Files:**
- Modify: `src/candidates.rs`, `src/main.rs`.

**Interfaces:**
- Consumes Tasks 1-2.
- Produces:
  - `pub fn apply_candidate_edges(artifact_bundle: &mut Value, artifact_snapshot: &str, scan_bundle: &Value, scan_snapshot: &str, ranked: &[RankedCandidate], provenance: &Value) -> Result<(), String>`
  - CLI: `preview-provenance map-candidates <artifact-bundle> <artifact-snapshot> <scan-bundle> <scan-snapshot> [--cache-dir <dir>] [--top <n>]`
  - provenance object shape: `{extractor:"fastembed-rs",extractorVersion:"7.8.0",model:"AllMiniLML6V2Q",inputDigest:<64 hex>}`

- [ ] **Step 1: Write failing tests**
  - merging copies scan nodes once without duplicating existing node IDs;
  - clear single winner produces one inferred `calls` edge with no confirmation state but with `mappingCandidate` provenance/score/matched fields;
  - near-tied high scorers all within top N produce inferred edges with `confirmation.state="unresolved"` and a bounded note;
  - codeLink revision different from the scan snapshot produces `confirmation.state="stale"`;
  - output validates with existing `validate` and scan nodes/edges never become confirmed.

- [ ] **Step 2: Run test to verify it fails**
  - `cargo test candidate_edges --locked` fails.

- [ ] **Step 3: Implement merge and CLI**
  - `--top` defaults to 3 and is capped at 10; parse only decimal usize.
  - Candidate thresholds live in named constants: initial `MIN_SCORE: f32 = 0.35`, `AMBIGUITY_MARGIN: f32 = 0.03`; tune only after measured fixture evidence and record final values in the report/docs.
  - Copy scan nodes needed by candidates plus all scan nodes required for reviewer context (prefer all scan nodes when small; never mutate input files).
  - Do not copy scan dependency edges into the artifact snapshot unless their endpoints were copied; when copied, they remain `inferred`.

- [ ] **Step 4: Run tests and validation**
  - `cargo test candidate_edges --locked` passes; a generated synthetic draft passes `validate`.

- [ ] **Step 5: Commit**
  - `git add src/candidates.rs src/main.rs && git commit -m "emit inferred candidate mapping drafts"`

### Task 4: Synthetic corpus, precision@3, and negative-case acceptance

**Files:**
- Create: `examples/candidate-mapping-src/` synthetic source tree.
- Create or modify: `examples/candidate-mapping.bundle.json`, `examples/candidate-mapping.scan.json`, `examples/candidate-mapping.expected.json`.
- Create: `tests/candidate-mapping-acceptance.mjs`.

**Interfaces:**
- Consumes CLI from Task 3.
- Expected file shape: `{snapshot, top:3, mappings:{<objectId>:<sourceNodeId>}, negativeCases:{sameLabel:[...], renamedFile:<objectId>, wrongRevision:<objectId>}}`.

- [ ] **Step 1: Write failing acceptance script**
  - build scan output from synthetic source with `scan`;
  - run `cache-candidate-model` once in a temp cache, then `map-candidates` with `HF_HUB_OFFLINE=1`;
  - validate output;
  - compute precision@3 per object and overall against expected synthetic mappings;
  - assert same-label controls do not produce a confident wrong mapping; renamed-file and wrong-revision cases are unresolved/stale;
  - assert every generated mapping edge has `inferred:true` and `mappingCandidate` extractor/model/inputDigest/score/matchedFields;
  - assert `impact` treats a candidate endpoint as `candidates`, not confirmed `items`.

- [ ] **Step 2: Run script to verify it fails**
  - `node tests/candidate-mapping-acceptance.mjs` fails before fixtures/CLI are complete.

- [ ] **Step 3: Implement synthetic corpus and fixtures**
  - Use at least two same-label Review targets plus enough distractor modules (>3) for meaningful top-3 measurement.
  - Include renamed-file and wrong-revision variants in temporary mutated copies, not as confusing valid examples.
  - Keep all text and code synthetic.

- [ ] **Step 4: Run acceptance and tune only documented constants/input sketching**
  - Record measured precision@3 and per-object top candidates in a JSON artifact under `docs/reviews/` or the PR body.
  - If precision is poor, that is a milestone finding; do not fake it by hard-coding fixture IDs.

- [ ] **Step 5: Commit**
  - `git add examples/candidate-mapping* tests/candidate-mapping-acceptance.mjs docs/reviews/<file> && git commit -m "measure synthetic candidate mapping acceptance"`

### Task 5: Timing evidence, docs, and final verification

**Files:**
- Modify: `docs/local-model-candidate-mapping.md`, `docs/rpd.md`, optionally `README.md`.
- Create: `docs/reviews/2026-11-26-local-candidate-ranker.md`.

**Interfaces:**
- Consumes measured output from Task 4.

- [ ] **Step 1: Add timing evidence**
  - Time a scripted/manual reviewer flow from selected synthetic capture+source input to one confirmed symptom-to-source link with ranker output and without ranker output.
  - Record wall-clock minutes, assistance, corrections, and that this is synthetic first evidence rather than a fresh-user real-project result.

- [ ] **Step 2: Update docs accurately**
  - `local-model-candidate-mapping.md`: change status from unimplemented direction to prototype result; record dependency, cache boundary, precision, negative outcomes, limits.
  - `rpd.md`: update current stage/milestone row only after PR verification; do not claim real-project V1 completion.
  - Document exact commands for cache, scan, mapping, validation, acceptance.

- [ ] **Step 3: Run full verification**
  - `cargo test --locked`
  - `cargo clippy --locked --all-targets -- -D warnings`
  - `cargo build --locked`
  - `node tests/cli-http-parity.mjs`
  - `node tests/candidate-mapping-acceptance.mjs` with cached model
  - `cd web && npm test && npm run build`

- [ ] **Step 4: Review diff and open PR**
  - Inspect complete diff for unrelated changes and trust-boundary regressions.
  - PR body follows template, separates request acceptance from readback, includes negative cases and measured precision/timing.

- [ ] **Step 5: Commit and push**
  - Commit docs/evidence separately from implementation when practical; push branch and open PR.
