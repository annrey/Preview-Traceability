# Structural Candidate Ranking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce semantic false positives in local candidate mapping by adding bounded TypeScript structural ownership signals while preserving the rule that ranking never confirms evidence.

**Architecture:** Extend the existing read-only `scan` draft with conservative structural facts in the controlled `pluginData` channel, read those facts plus scan dependency direction in `candidates.rs`, and combine them with the local embedding score as an explicit ranking-only heuristic. Measure the same reconstructed dogfooding selector case before and after the change; keep real project artifacts local and commit only synthetic fixtures plus sanitized measurements.

**Tech Stack:** Rust, serde_json, FastEmbed/AllMiniLML6V2Q, Node.js acceptance scripts, synthetic TypeScript fixtures.

**Spec:** [local-model-candidate-mapping](../../local-model-candidate-mapping.md), [candidate-ranker real-project proof](../../reviews/2026-11-26-candidate-real-project-proof.md), and [mapping-contract](../../mapping-contract.md).

## Global Constraints

- Preserve the non-invasive boundary: read only user-selected source files; never execute, instrument, or modify the target.
- Structural facts are candidate-ranking leads, never automatic confirmation or runtime evidence.
- Do not commit real project artifacts; committed tests use synthetic material.
- `pluginData` keys must be namespaced and values bounded single-line text under the existing schema rules.
- Every generated candidate remains `inferred` with bounded `mappingCandidate` provenance.
- The exact FastEmbed model and revision remain `AllMiniLML6V2Q` / `751bff37182d3f1213fa05d7196b954e230abad9`.

## Review Focus

- Secret-shaped or non-visible source strings must not be copied into scan structural facts; tests use secret-like strings and prove they are absent.
- A caller module that merely imports the owning view must not outrank that owner solely because it shares runtime vocabulary.
- A module with no DOM/control ownership must not become confident merely because the embedding score is high.
- Existing scan bundles without structural facts must still rank exactly as ordinary embedding candidates.
- Reranking must not treat structural facts as confirmation; unresolved/stale lifecycle behavior must remain unchanged.

---

### Task 1: Baseline reconstructed dogfooding benchmark

**Files:**
- Create: `/tmp/pt-structural-benchmark/` local input files only
- Modify: none

**Interfaces:**
- Produces: baseline rank/score for `module:views/finding.ts` and `module:views/assembly.ts` in `/tmp/pt-structural-benchmark/baseline-summary.json`

- [ ] **Step 1: Build the current pre-change CLI**

Run: `cargo build --locked`
Expected: existing binary builds at the branch base.

- [ ] **Step 2: Create the reconstructed artifact and scan locally**

Construct `/tmp/pt-structural-benchmark/artifact.json` with one hotspot target:

- id `target:original-runtime-reference`
- label `Original runtime reference`
- contextLabel `finding editor`
- description `selector for choosing a frozen receipt or current run`

Run `target/debug/preview-provenance scan /Users/devin/repos/pt-real-target/web/src dogfooding-scan > /tmp/pt-structural-benchmark/scan.json`. This is a reconstructed benchmark input, not the original dogfooding capture and not committed evidence.

- [ ] **Step 3: Cache the pinned model and record baseline ranking**

Run `cache-candidate-model --cache-dir /tmp/pt-structural-benchmark/cache`, then `map-candidates ... --top 10 --format summary --out baseline-draft.json`. Record rank and score for `module:views/finding.ts` and `module:views/assembly.ts` in `baseline-summary.json`.

- [ ] **Step 4: Commit**

No repository commit; this is local baseline evidence only.

### Task 2: Structural fact extraction in scan output

**Files:**
- Modify: `src/scan.rs`
- Modify: `examples/candidate-mapping-src/src/reviewDraft.ts`
- Modify: `examples/candidate-mapping-src/src/reviewReady.ts`
- Test: `src/scan.rs` unit tests and `tests/candidate-mapping-acceptance.mjs`

**Interfaces:**
- Produces: scan nodes may contain bounded `pluginData` keys:
  - `scan.extractor`: `typescript-static-v1`
  - `scan.visibletext`: comma-separated lowercase visible UI tokens, maximum 360 characters
  - `scan.controls`: comma-separated control descriptors such as `select:run`, maximum 240 characters
  - `scan.events`: comma-separated event descriptors such as `change:run`, maximum 240 characters
  - `scan.serialization`: comma-separated serialization/type tokens, maximum 240 characters

- [ ] **Step 1: Write failing scan unit tests**

Test a synthetic TypeScript view containing `<select name="run">`, `.onchange`, `addEventListener('click'`, `serializeFinding`, visible label text, and a secret-shaped non-visible string. Assert visible/control/event/serialization facts exist, are bounded, and the secret-shaped string does not.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked scan::tests::structural -- --nocapture`
Expected: FAIL because structural extraction does not exist.

- [ ] **Step 3: Implement conservative structural extraction in `src/scan.rs`**

Extract only static UI-shaped facts: HTML/JSX text-node tokens, form control tag/name descriptors, DOM event ownership markers, and serialization identifiers. Do not copy arbitrary string literals. Bound and normalize values before writing `pluginData`.

- [ ] **Step 4: Run scan and validation tests**

Run: `cargo test --locked scan::`
Expected: PASS, including validation of scanned output.

- [ ] **Step 5: Commit**

`git add src/scan.rs examples/candidate-mapping-src/src/*.ts tests/candidate-mapping-acceptance.mjs && git commit -m "extract structural scan facts"`

### Task 3: Structural ranking features

**Files:**
- Modify: `src/candidates.rs`
- Modify: `src/main.rs` validation wording only if score semantics are named incorrectly
- Test: `src/candidates.rs` unit tests and `tests/candidate-mapping-acceptance.mjs`

**Interfaces:**
- Consumes: scan `pluginData` keys from Task 2 and `dependsOn` edges already present in scan bundles
- Produces: `SourceSymbol` structural fields and dependency sets internal to `candidates.rs`; `RankedCandidate.score` becomes a bounded hybrid ranking score; `matchedFields` may include `structure:<name>` explanations

- [ ] **Step 1: Write failing candidate unit tests**

Create an owner/caller fixture: the caller shares runtime vocabulary and imports the owner; the owner contains the visible `<select name="run">` and change handler. Assert the owner ranks ahead of the caller and explanations name structural ownership/dependency direction. Also assert a scan bundle without structural facts still returns candidates.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked candidates::tests::structural -- --nocapture`
Expected: FAIL because structural scoring does not exist.

- [ ] **Step 3: Implement structural extraction readback and hybrid ranking**

Parse bounded structural facts from scan nodes in `source_symbols`; attach direct dependency/dependent node IDs from scan `dependsOn` edges. Compute a transparent structural score from visible-text overlap, control ownership, event ownership, serialization overlap, and caller/dependency direction. Combine it with the non-negative cosine score as a documented bounded ranking score; never emit confidence or confirmation from structure alone.

- [ ] **Step 4: Update digest and validation semantics**

Include structural facts and dependency direction in `canonical_input_digest`; update any user-facing wording that incorrectly calls the hybrid score a pure cosine score while preserving the existing numeric `-1..1` bound.

- [ ] **Step 5: Run candidate tests and acceptance**

Run: `cargo test --locked candidates:: && cargo build --locked && node tests/candidate-mapping-acceptance.mjs`
Expected: PASS; synthetic negative cases remain unresolved/stale rather than confirmed.

- [ ] **Step 6: Commit**

`git add src/candidates.rs src/main.rs tests/candidate-mapping-acceptance.mjs && git commit -m "rank candidates with structural ownership"`

### Task 4: Post-change benchmark and measurement artifact

**Files:**
- Create: `docs/reviews/2026-11-26-structural-candidate-ranking.json`
- Modify: `docs/local-model-candidate-mapping.md`
- Modify: `docs/rpd.md`

**Interfaces:**
- Consumes: `/tmp/pt-structural-benchmark/baseline-summary.json` from Task 1
- Produces: sanitized comparison artifact with baseline/current rank, score, top false positive, benchmark reconstruction limits, and explicit non-goals

- [ ] **Step 1: Rerun the same reconstructed benchmark**

Use the same artifact/scan input shape and pinned model cache. If scan output now contains structural facts, regenerate the scan with the new binary; record that the scan extractor version changed. Write `/tmp/pt-structural-benchmark/current-summary.json`.

- [ ] **Step 2: Compare ranking outcomes**

Record correct-module rank/score, false-positive rank/score, whether the correct module moved up, and whether any false positive outranks it. If the correct module does not improve, tune the transparent scoring weights once and rerun; if it still does not improve, document the negative result rather than hiding it.

- [ ] **Step 3: Write the sanitized measurement artifact**

Create `docs/reviews/2026-11-26-structural-candidate-ranking.json` with exact input reconstruction fields, baseline/current numbers, model revision, CLI revision, and limitations. Do not include capture bytes or real source content.

- [ ] **Step 4: Update docs/RPD status**

Document structural ranking as implemented prototype evidence, not human timing or independent real-world proof.

- [ ] **Step 5: Commit**

`git add docs/reviews/2026-11-26-structural-candidate-ranking.json docs/local-model-candidate-mapping.md docs/rpd.md && git commit -m "document structural ranking benchmark"`

### Task 5: Full verification and PR review

**Files:**
- Modify: any defects found during review

- [ ] **Step 1: Run full local verification**

Run: `cargo test --locked`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo build --locked`, `npm --prefix web test`, `npm --prefix web run build`, `node tests/cli-http-parity.mjs`, and `node tests/candidate-mapping-acceptance.mjs`.
Expected: all exit 0.

- [ ] **Step 2: Review the diff before opening the PR**

Inspect `git diff --merge-base origin/main` for unrelated changes, real artifacts, secrets, or overbroad extraction. Fix defects before opening the PR.

- [ ] **Step 3: Open the PR and settle CI/Devin Review**

Use the repository PR template with stepwise verification and negative cases. Push review fixes in focused commits and triage every Devin Review finding.
