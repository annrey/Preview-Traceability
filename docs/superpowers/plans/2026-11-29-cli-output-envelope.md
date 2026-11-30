# CLI output envelope Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every CLI success and failure emit one versioned JSON envelope by default, with an explicit legacy migration mode.

**Architecture:** Introduce a small CLI outcome/error layer in `src/main.rs`, refactor one-shot command handlers to return structured values instead of printing directly, and print exactly one envelope or legacy document at the outer boundary. Keep HTTP handlers and query logic unchanged; CLI/HTTP parity compares HTTP JSON with the envelope's unwrapped `result`.

**Tech Stack:** Rust, serde_json, existing Node CLI/HTTP parity harness, synthetic fixtures.

**Spec:** `docs/superpowers/specs/2026-11-29-cli-output-envelope-design.md`

## Global Constraints

- Do not execute, instrument, or modify the target project.
- Do not auto-confirm scan edges or mapping candidates; scan/candidate edges remain `inferred`.
- `confirm` remains the only command in scope that intentionally mutates a user-selected bundle; preserve its atomic write behavior.
- `map-candidates --out` must still refuse to overwrite either input bundle.
- No real project artifacts; tests use synthetic fixtures only.
- Default output is the versioned envelope. `--output-format legacy` before the command is the only legacy migration escape.
- `--output-format` is global; `map-candidates --format bundle|summary` remains command-specific.

## Review Focus

- A malformed argument list must produce `invalid_usage`, not a partially executed command.
- A missing input file and malformed bundle must have distinct stable codes (`input_unreadable` vs `invalid_bundle` or a more specific input code).
- A failed `check-mapping-proof` evaluation must preserve its report inside `error.details.report` while exiting nonzero with `check_failed`.
- Scan warnings must not leak as human stderr in envelope mode and must not turn a successful scan into an error.
- Envelope mode must print exactly one stdout JSON document; query parity must compare `result`, not the outer wrapper.

---

### Task 1: CLI envelope kernel

**Files:**
- Modify: `src/main.rs` near `USAGE` and before `main`
- Test: `src/main.rs` unit tests

**Interfaces:**
- Produces:
  - `enum CliOutputFormat { Envelope, Legacy }`
  - `struct CliError { code: &'static str, message: String, details: Option<Value> }`
  - `struct CliSuccess { command: &'static str, result: Value, legacy_text: Option<String>, warnings: Vec<String> }`
  - `fn cli_success(command, result, legacy_text) -> CliSuccess`
  - `fn envelope_success(output: &CliSuccess) -> Value`
  - `fn envelope_error(command: &str, error: &CliError, warnings: &[String]) -> Value`
  - `fn parse_output_format(args: &[OsString]) -> Result<(CliOutputFormat, Vec<OsString>), CliError>` where the flag is accepted only as leading `--output-format envelope|legacy`
  - `fn print_cli_success(output: &CliSuccess, format: CliOutputFormat)`
  - `fn print_cli_error(command: &str, error: &CliError, warnings: &[String], format: CliOutputFormat)`
  - error constructors `usage_error()`, `invalid_input(error)`, `input_unreadable(error)`, `invalid_bundle(error)`, `write_failed(error)`, `operation_failed(error)`

- [ ] **Step 1: Write failing unit tests**

Add tests asserting: a success envelope has exact keys/schema/status/command/result; an error envelope omits `result` and carries `error.code`; warnings appear only when nonempty; leading `--output-format legacy` is parsed and removed; unknown or misplaced output-format input is `invalid_usage`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked cli_envelope -- --nocapture`
Expected: FAIL because the types/functions do not exist.

- [ ] **Step 3: Implement the kernel**

Implement the interfaces above. `CliError` implements `Display` using `message` and `std::error::Error`. `envelope_success` inserts top-level `warnings` only when nonempty. `envelope_error` inserts `details` only when present.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --locked cli_envelope -- --nocapture`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main.rs
git commit -m "add cli output envelope kernel"
```

### Task 2: Return structured results from one-shot commands

**Files:**
- Modify: `src/main.rs` (`confirm_command`, `review_command`, `check_mapping_proof_command`, `record_candidate_decision_command`, `main` batch dispatch)
- Modify: `src/adapters.rs` (`run` return type only)
- Test: existing cargo tests compile; focused behavior tests added in `src/main.rs`

**Interfaces:**
- Consumes: Task 1 kernel.
- Produces:
  - `fn run_batch_command(args: &[OsString]) -> Result<CliSuccess, CliError>`
  - `fn review_command(args) -> Result<Value, CliError>`
  - `fn confirm_command(args) -> Result<Value, CliError>`
  - `fn check_mapping_proof_command(args) -> Result<Value, CliError>`; a completed failed proof becomes `CliError { code: "check_failed", details: Some({"report": report}) }`
  - `fn record_candidate_decision_command(args) -> Result<Value, CliError>`
  - `adapters::run(args) -> Result<ImportReport, ImportError>`

- [ ] **Step 1: Write failing structural tests**

Add unit tests for error mapping helpers used by `review_command`: `ReviewError::InvalidFinding` maps to `invalid_finding`, `AnchorNotFound` to `anchor_not_found`, and `BundleMismatch` to `bundle_digest_mismatch`. Add a test that a failed proof-shaped outcome can be represented as `check_failed` with `details.report.status == "failed"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked cli_error_mapping -- --nocapture`
Expected: FAIL because the mapping helpers do not exist.

- [ ] **Step 3: Refactor command handlers**

Move printing out of the command handlers. Each handler returns its current JSON value as `Value`; `adapters::run` returns `ImportReport` for the caller to serialize. Preserve existing legacy values exactly. Map usage/UTF-8 failures to `invalid_usage` or `invalid_input`, input reads to `input_unreadable`, bundle validation/parse failures to `invalid_bundle`, writes to `write_failed`, overwrite/refusal conflicts to `conflict`, model/cache failures to `unavailable`, and review errors through the explicit mapping above. Do not change query logic or mutation behavior.

- [ ] **Step 4: Add `run_batch_command`**

Implement `run_batch_command` for `validate`, `inspect`, `index`, `impact`, `path`, `review`, `import`, `scan`, `cache-candidate-model`, `map-candidates`, `check-mapping-proof`, `record-candidate-decision`, and `confirm`. Each returns `CliSuccess` whose `result` is the prior JSON output. `validate` uses result `{"status":"valid"}` plus legacy text `Valid bundle`. `scan` initially keeps legacy warning behavior while the structured scan warning task is pending.

- [ ] **Step 5: Route batch commands through the central printer in legacy mode**

Change `main` batch-command dispatch to call `run_batch_command` and `print_cli_success`/`print_cli_error` with `CliOutputFormat::Legacy`. Preserve the existing success shapes; `check_failed` legacy printing uses `details.report` so failed proof output remains the prior JSON report. Serve dispatch remains separate until Task 4.

- [ ] **Step 6: Run compile and focused tests**

Run: `cargo test --locked cli_error_mapping -- --nocapture` and `cargo test --locked confirm::tests -- --nocapture`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/main.rs src/adapters.rs
git commit -m "return structured cli command results"
```

### Task 3: Structured scan warnings

**Files:**
- Modify: `src/scan.rs`
- Modify: `src/main.rs` scan branch in `run_batch_command`
- Test: `src/scan.rs` unit tests

**Interfaces:**
- Consumes: Task 2 `CliSuccess.warnings`.
- Produces: `pub fn scan_with_warnings(root: &Path, snapshot_id: &str) -> Result<(Value, Vec<String>), String>`; existing `scan(root, snapshot_id)` remains as a compatibility wrapper returning only the bundle.

- [ ] **Step 1: Write failing warning test**

Add `scan_reports_skipped_files_as_structured_warnings`: a temp source tree has one valid `a.ts` and one file whose stem cannot anchor a code link; `scan_with_warnings` succeeds, the bundle contains `module:a.ts`, and warnings contain the skipped relative path. Assert `scan` still returns only the bundle.

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --locked scan::tests::scan_reports_skipped -- --nocapture`
Expected: FAIL because `scan_with_warnings` does not exist.

- [ ] **Step 3: Implement warning collection**

Collect the current skipped-file and no-parse-tree messages in a vector inside `scan_with_warnings`. `scan` preserves current behavior by printing those warnings to stderr for legacy callers that use the old function path; `run_batch_command` attaches them to `CliSuccess.warnings` instead.

- [ ] **Step 4: Run test to verify it passes**

Run: `cargo test --locked scan::tests::scan_reports_skipped -- --nocapture`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/scan.rs src/main.rs
git commit -m "structure scan warnings"
```

### Task 4: Wire envelope/legacy output and serve startup

**Files:**
- Modify: `src/main.rs` (`main`, `serve`, usage text)
- Modify: `tests/cli-http-parity.mjs`
- Create: `tests/cli-output-envelope.mjs`
- Modify: `.github/workflows/ci.yml` if a separate test file is used

**Interfaces:**
- Consumes: Tasks 1-3.
- Produces: process behavior specified in the spec. `serve` output result is `{"status":"listening","url","mode","bundleSha256"}` in envelope mode and the legacy `Preview available at ...` line in legacy mode.

- [ ] **Step 1: Write failing process tests**

Create `tests/cli-output-envelope.mjs` with spawnSync cases from the spec: valid validate success envelope; invalid bundle nonzero error envelope; digest mismatch; missing anchor; missing input; query result unwrapping; scan warnings structured with empty stderr; failed `check-mapping-proof` as `check_failed` with `details.report`; legacy validate/raw query output. Each case parses stdout as exactly one JSON document in envelope mode.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo build --locked && node tests/cli-output-envelope.mjs`
Expected: FAIL because default output is not yet enveloped.

- [ ] **Step 3: Wire outer boundary**

Parse leading `--output-format`, defaulting to `Envelope`. Print exactly one document for one-shot success/error. In legacy mode print prior success shapes; in envelope mode print scan warnings top-level and keep stderr empty. Classify unexpected errors as `operation_failed` rather than dropping them.

- [ ] **Step 4: Structure serve startup**

Before `axum::serve`, print either the envelope success document or the legacy line. Serve failures after startup use the outer error path when startup fails before the line is printed; once serving, runtime termination behavior is unchanged.

- [ ] **Step 5: Update parity harness**

In `tests/cli-http-parity.mjs`, unwrap `result` for CLI query outputs and parse the serve startup envelope. Add explicit legacy spot checks in `cli-output-envelope.mjs` rather than weakening parity.

- [ ] **Step 6: Run process tests**

Run: `cargo build --locked && node tests/cli-output-envelope.mjs && node tests/cli-http-parity.mjs`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/main.rs tests/cli-http-parity.mjs tests/cli-output-envelope.mjs .github/workflows/ci.yml
git commit -m "emit unified cli output envelopes"
```

### Task 5: Document the CLI contract and status

**Files:**
- Create: `docs/cli-contract.md`
- Modify: `README.md`
- Modify: `docs/rpd.md`
- Modify: `docs/task-contract-audit.md`

**Interfaces:**
- Consumes: Tasks 1-4 behavior.
- Produces: user-facing contract with envelope shape, output-format migration escape, error-code table, serve/help behavior, warning semantics, and trust-boundary limits.

- [ ] **Step 1: Write contract documentation**

Document the exact envelope, examples, error-code table, legacy mode, and the fact that messages are human-readable but not contractual. State clearly that command-specific result schemas remain owned by their commands.

- [ ] **Step 2: Update status without overclaiming**

Update RPD/task audit to mark machine-readable CLI output improved for covered commands. Keep schema migration, revision-aware source resolution, import-mapping basis, stale async error, human timing, independent proof, and release packaging open.

- [ ] **Step 3: Inspect docs for overclaiming**

Confirm docs do not claim schema migration, source resolution, generalized precision, human timing, independent proof, or target execution evidence.

- [ ] **Step 4: Commit**

```bash
git add docs/cli-contract.md README.md docs/rpd.md docs/task-contract-audit.md
git commit -m "document cli output envelope contract"
```

### Task 6: Full verification and review

**Files:**
- Modify: any defects found during verification or review

**Interfaces:**
- Consumes: Tasks 1-5.
- Produces: verified branch ready for PR.

- [ ] **Step 1: Run full verification**

Run: `cargo test --locked`, `cargo build --locked`, `node tests/cli-output-envelope.mjs`, `node tests/cli-http-parity.mjs`, `node tests/candidate-mapping-acceptance.mjs`, `cargo clippy --locked --all-targets -- -D warnings`, `npm --prefix web test`, `npm --prefix web run build`
Expected: all exit 0.

- [ ] **Step 2: Inspect diff for trust-boundary regressions**

Confirm no target execution, no automatic confirmation, no real project artifacts, no dependency changes, no mutation outside existing confirm/out-file behavior, and no schema-version change to bundle or finding formats.

- [ ] **Step 3: Review branch and commit fixes if needed**

Use a focused commit message such as `fix cli envelope review findings`.

## Self-review notes

- The spec's unified success/error envelope, default/legacy behavior, command coverage, warnings, proof failure, taxonomy, compatibility, trust-boundary, documentation, and verification requirements each map to a task.
- The plan intentionally does not implement schema migration or revision-aware source resolution; those remain separate V3 gaps.
- Human reviewer timing, independent real-project proof, render/dataflow provenance, and release packaging remain outside scope.
