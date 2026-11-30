# Import Mapping Basis and Stale Async Error Guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose auditable import-mapping basis/conflicts/target status while keeping mappings unconfirmed, and gate stale path-query failures by request identity.

**Architecture:** Extend the existing adapter report with additive optional mapping metadata and an optional validated target context. Extend the existing path-query helper's promise chain so superseded failures are indistinguishable to callers from aborts.

**Tech Stack:** Rust, serde_json, TypeScript, node:test.

**Spec:** `docs/superpowers/specs/2026-11-29-import-mapping-async-guard-design.md`

## Global Constraints

- Never execute, instrument, or modify the target project.
- Do not commit real project artifacts; committed tests use synthetic material.
- No automatic confirmation and no bulk confirmation default.
- Import output compatibility: existing `objectId`, record ids, report shape, and sidecar precedence remain unchanged.
- The CLI remains envelope-first; changed CLI usage/errors must emit structured envelopes.

## Review Focus

- A broad fallback and precise key pointing at different targets must expose both rather than silently confirm either.
- An absent object in a validated snapshot must be `missing`, not `present` or an import failure.
- Supplying only one of `--bundle`/`--snapshot` must be invalid usage.
- A stale rejection that is not an `AbortError` must not overwrite newer UI state.
- A current rejection must preserve its original message so the user can retry or diagnose.

---

### Task 1: Import mapping basis metadata

**Files:**
- Modify: `src/adapters.rs`
- Test: `src/adapters.rs` unit tests

**Interfaces:**
- Produces: `ImportRecord.mapping: Option<ImportMapping>` serialized as optional `mapping`.
- Produces: `MappingMatch { key: String, kind: &'static str, object_id: String }` serialized camelCase.
- Produces: `mapping_matches(...) -> Vec<MappingMatch>` preserving existing precedence: record, native ids, unsalted legacy, line, session, salted legacy.

- [ ] **Step 1: Write failing tests**

Add tests asserting:
- for a sidecar containing both a record key to `target:review-draft` and that record's `line:N` key to `service:review-draft`, the winner remains `target:review-draft`, `mapping.basis.kind == "record"`, candidates contain both in precedence order, conflicts contain only the line target, and `confirmation == "unconfirmed"`;
- a record with no matches still has no `mapping` field when serialized;
- serialized output keeps the existing top-level `objectId`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked mapping_basis -- --nocapture`
Expected: FAIL because `mapping` does not exist.

- [ ] **Step 3: Implement additive mapping metadata**

Implement the interfaces above in `src/adapters.rs`. Gather all matching keys in the existing precedence order, deduplicated by key, without changing `mapped_object` compatibility behavior. `conflicts` are non-winning matches with different object ids.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --locked mapping_basis -- --nocapture`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/adapters.rs && git commit -m "expose import mapping basis"`

### Task 2: Optional target snapshot validation

**Files:**
- Modify: `src/adapters.rs`
- Test: `src/adapters.rs` unit tests

**Interfaces:**
- Consumes: Task 1 `ImportMapping`/`MappingMatch`.
- Produces: `TargetSnapshot { snapshot: String, object_ids: BTreeSet<String> }`.
- Produces: `load_target_snapshot(path: &Path, snapshot: &str) -> Result<TargetSnapshot, ImportError>`.
- Produces: `import_with_target(format_name, file, map_path, target: Option<&TargetSnapshot>) -> Result<ImportReport, ImportError>`; existing `import` remains a compatibility wrapper.

- [ ] **Step 1: Write failing tests**

Add tests asserting:
- with `examples/captured-orders.bundle.json` snapshot `captured-orders-v1`, a mapping to `target:review-draft` reports `target.status == "present"` and `target.snapshot == "captured-orders-v1"`;
- a mapping to `target:missing` reports `target.status == "missing"` and remains `confirmation == "unconfirmed"`;
- loading a missing snapshot id returns an error;
- CLI parsing accepts `--bundle` and `--snapshot` only as a pair.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked target_snapshot -- --nocapture`
Expected: FAIL because target types/flags do not exist.

- [ ] **Step 3: Implement target validation and CLI flags**

Implement the interfaces above. Extend `run` argument parsing with `--bundle <path>` and `--snapshot <id>`; require both. Read no more than `MAX_BUNDLE_BYTES`, call crate-level `validate`, parse the bundle, and collect node ids for the selected snapshot.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --locked target_snapshot -- --nocapture`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/adapters.rs && git commit -m "validate import mapping targets"`

### Task 3: Gate stale path-query failures

**Files:**
- Modify: `web/src/path-query.ts`
- Test: `web/test/path-query.test.mjs`

**Interfaces:**
- Consumes: existing `createPathQuery(load, apply)` and its `submit`/`invalidate` API.
- Produces: no API shape change; stale failures reject with an Error whose `name` is `AbortError` and whose `cause` is the original failure.

- [ ] **Step 1: Write failing tests**

Add tests asserting:
- when an older request rejects after a newer request succeeds, the older rejection has `name == "AbortError"`, its `cause` is the original failure, and only the newer success is applied;
- after `invalidate`, a non-AbortError rejection is also abort-shaped;
- a current rejection preserves the original error object/message.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix web test -- --test-name-pattern=stale`
Expected: FAIL because stale failures currently pass through unchanged.

- [ ] **Step 3: Implement failure gating**

In `createPathQuery.submit`, chain a rejection handler that compares the captured ticket id with the current ticket. For stale ids, throw `Object.assign(new Error('Path query superseded.'), { name: 'AbortError', cause: error })`; otherwise rethrow the original error.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix web test -- --test-name-pattern=stale`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add web/src/path-query.ts web/test/path-query.test.mjs && git commit -m "gate stale path query failures"`

### Task 4: Documentation and status updates

**Files:**
- Modify: `docs/agent-integration.md`
- Modify: `docs/task-contract-audit.md`
- Modify: `docs/rpd.md`
- Modify: `README.md` only if the CLI synopsis is materially incomplete

- [ ] **Step 1: Update docs**

Document additive `mapping` metadata, optional `--bundle/--snapshot`, target statuses, unconfirmed semantics, and the stale async guard. Fix the awkward duplicated wording in the merged V3 status while touching `docs/rpd.md`.

- [ ] **Step 2: Run documentation-independent smoke tests**

Run: `cargo test --locked mapping_basis target_snapshot` if supported by filters, otherwise focused test names from earlier tasks.
Expected: PASS.

- [ ] **Step 3: Commit**

`git add docs README.md && git commit -m "document import mapping basis contract"`

### Task 5: Full verification and final review

**Files:**
- Create/update: `.superpowers/sdd/2026-11-29-import-mapping-async-guard/final-review.md` locally (not necessarily committed if ignored)

- [ ] **Step 1: Run full verification**

Run all commands listed in the spec. Expected: all pass.

- [ ] **Step 2: Self-review diff**

Review `git diff origin/main...HEAD`; specifically inspect additive report compatibility, precedence preservation, target validation failure behavior, stale error wrapping, and trust-boundary wording. Record findings and residual risks.

- [ ] **Step 3: Commit any review fixes**

Use focused commits. Do not commit unrelated lockfile or dependency churn.
