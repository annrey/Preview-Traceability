# Schema Version Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement canonical bundle semver compatibility, validation reporting, scan writer output, and a safe legacy-to-current migration command.

**Architecture:** Parse the bundle version as either legacy integer or release semver inside the existing Rust validation boundary, returning a small schema assessment to the CLI. Perform migration at raw JSON value level only after duplicate-key rejection and structural validation, preserving unknown fields semantically while canonicalizing formatting.

**Tech Stack:** Rust, serde_json, node:test integration harness.

**Spec:** `docs/superpowers/specs/2026-11-30-schema-version-migration-design.md`

## Global Constraints

- Never execute, instrument, or modify the target project.
- Do not commit real project artifacts; committed tests use synthetic material.
- No automatic confirmation and no bulk confirmation default.
- Only the bundle schema changes meaning; finding, receipt, import-report, ledger, store-envelope and CLI-envelope versions stay unchanged.
- Integer `schemaVersion: 1` must remain readable indefinitely.

## Review Focus

- A newer compatible `1.x.y` bundle must not be rejected merely because this binary is older.
- A pre-release or major-2 schema must not be silently treated as compatible.
- Migration must not collapse duplicate keys or drop unknown additive fields.
- Migration must never overwrite an existing output file.
- Existing integer-`1` examples and scan/candidate acceptance flows must continue to work.

---

### Task 1: Schema version assessment in validation

**Files:**
- Modify: `src/main.rs` (`Bundle`, `validate`)

**Interfaces:**
- Produces: `const CURRENT_BUNDLE_SCHEMA_VERSION: &str = "1.0.0"`.
- Produces: `enum SchemaCompatibility { LegacyV1, Current, CompatibleNewer }` with `as_str() -> &'static str`.
- Produces: `struct SchemaAssessment { input_version: String, compatibility: SchemaCompatibility }`.
- Produces: `fn validate(bytes: &[u8]) -> Result<SchemaAssessment, String>`; existing callers may ignore the success value.

- [ ] **Step 1: Write failing tests**

Add Rust tests asserting:
- integer `1` returns `LegacyV1` and input version `"1"`;
- string `"1.0.0"` returns `Current`;
- string `"1.1.0"` returns `CompatibleNewer`;
- `"2.0.0"`, integer `2`, malformed `"1.0"`, and pre-release `"1.1.0-alpha"` all error;
- an unknown root field in a `"1.0.0"` bundle still validates.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked schema_version -- --nocapture`
Expected: FAIL because the assessment type/string version support does not exist.

- [ ] **Step 3: Implement schema assessment**

Implement the interfaces above. Accept legacy integer `1` and stable numeric semver with optional build metadata; reject pre-release versions, malformed versions, and non-1 majors. Keep all existing structural validation unchanged.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --locked schema_version -- --nocapture`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/main.rs && git commit -m "assess bundle schema compatibility"`

### Task 2: Validate result metadata and canonical scan output

**Files:**
- Modify: `src/main.rs` (`run_batch_command` validate branch)
- Modify: `src/scan.rs`
- Test: `tests/cli-output-envelope.mjs`

**Interfaces:**
- Consumes: Task 1 `SchemaAssessment` and `CURRENT_BUNDLE_SCHEMA_VERSION`.
- Produces: validate envelope result `{status:"valid",schema:{inputVersion,compatibility,currentVersion}}`.

- [ ] **Step 1: Write failing tests**

Update envelope tests so integer-`1` validation reports `legacy-v1`, add a `"1.0.0"` fixture assertion for `current`, and assert scan output has string `"1.0.0"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo build --locked && node tests/cli-output-envelope.mjs`
Expected: FAIL because validate still returns only `{status:"valid"}` and scan writes integer `1`.

- [ ] **Step 3: Implement result metadata and scan writer**

Use the assessment in the validate branch. Change only scan bundle top-level `schemaVersion` to `CURRENT_BUNDLE_SCHEMA_VERSION`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --locked schema_version -- --nocapture && cargo build --locked && node tests/cli-output-envelope.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/main.rs src/scan.rs tests/cli-output-envelope.mjs && git commit -m "report bundle schema compatibility"`

### Task 3: Safe migrate command

**Files:**
- Modify: `src/main.rs` (usage, dispatch, migration helper)
- Test: `src/main.rs` unit tests and `tests/cli-output-envelope.mjs`

**Interfaces:**
- Consumes: Task 1 validation and Task 2 canonical version.
- Produces: `fn migrate_bundle_bytes(bytes: &[u8]) -> Result<Vec<u8>, String>`.
- Produces: CLI `preview-provenance migrate <input-bundle> <output-bundle>`.

- [ ] **Step 1: Write failing tests**

Add tests asserting:
- migration changes integer `1` to string `"1.0.0"` and preserves an unknown root/node/edge field semantically;
- duplicate object keys fail migration;
- already-semver input is rejected;
- CLI migration writes a new file whose readback validates as `current`;
- pre-existing output is `conflict` and unchanged.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked migrate_bundle -- --nocapture`
Expected: FAIL because migration does not exist.

- [ ] **Step 3: Implement migration and dispatch**

Implement `migrate_bundle_bytes` using duplicate-key rejection, structural validation, replacement of only the root `schemaVersion` value span in the original bytes (so high-precision numeric lexemes and unrelated formatting survive), and validation of migrated bytes. Add `migrate` to usage, central dispatch, known-command serve guard, and error classification. Write with create-new semantics; existing output is `conflict`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --locked migrate_bundle -- --nocapture && cargo build --locked && node tests/cli-output-envelope.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/main.rs tests/cli-output-envelope.mjs && git commit -m "add bundle schema migration command"`

### Task 4: Documentation and status updates

**Files:**
- Modify: `docs/mapping-contract.md`
- Modify: `docs/cli-contract.md`
- Modify: `docs/rpd.md`
- Modify: `README.md`

- [ ] **Step 1: Update docs**

Document the semver major/minor/patch commitment, permanent integer-`1` legacy spelling, pre-release/unsupported behavior, validation metadata, migration command/no-overwrite behavior, canonical scan output, and the fact that the first migration is marker-only because integer `1` and `"1.0.0"` are structurally identical.

- [ ] **Step 2: Run focused tests**

Run: `cargo test --locked schema_version -- --nocapture && cargo test --locked migrate_bundle -- --nocapture`
Expected: PASS.

- [ ] **Step 3: Commit**

`git add docs README.md && git commit -m "document bundle schema migration contract"`

### Task 5: Full verification and final review

**Files:**
- Create/update: `.superpowers/sdd/2026-11-30-schema-version-migration/final-review.md` locally

- [ ] **Step 1: Run full verification**

Run all commands listed in the spec. Expected: all pass.

- [ ] **Step 2: Self-review diff**

Review `git diff origin/main...HEAD`; specifically inspect compatibility acceptance, writer/output compatibility, duplicate-key preservation, no-overwrite migration, and unrelated schemaVersion boundaries. Record findings and residual risks.

- [ ] **Step 3: Commit any review fixes**

Use focused commits. Do not commit unrelated lockfile or dependency churn.
