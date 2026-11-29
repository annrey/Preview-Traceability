# pluginData metadata-cap policy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make scan metadata refresh deterministic at the 50-entry `pluginData` cap by preserving adapter metadata and using all-or-none fresh scan facts.

**Architecture:** Keep candidate ranking sourced from the original scan bundle. Treat `scan.*` entries copied into artifact nodes as a refreshable display cache: existing adapter entries win capacity, while fresh scan entries are copied only as a complete set or omitted as a complete set.

**Tech Stack:** Rust, serde_json, existing bundle validation and candidate tests.

**Spec:** `docs/superpowers/specs/2026-11-29-plugin-data-policy-design.md`

## Global Constraints

- Do not execute, instrument, or modify the target project.
- Do not auto-confirm scan edges or mapping candidates; scan/candidate edges remain `inferred`.
- Do not evict existing non-`scan.*` adapter metadata to make room for scan facts.
- Do not change `schemaVersion` or the 50-entry validation cap.
- Use synthetic fixture data only.

## Review Focus

- A node with 49 adapter entries plus one stale scan key must not retain stale scan provenance after refresh.
- An exact 50-entry union must retain the complete fresh scan set rather than dropping it unnecessarily.
- A fresh scan node with no metadata must still clear stale scan cache entries.
- Existing scan nodes whose non-metadata fields conflict must still be rejected.
- Ranking must remain based on the scan bundle, not the merged artifact display cache.

---

### Task 1: All-or-none scan metadata merge

**Files:**
- Modify: `src/candidates.rs` (`apply_candidate_edges`, candidate tests)

**Interfaces:**
- Consumes: existing `apply_candidate_edges(artifact_bundle, artifact_snapshot, scan_bundle, scan_snapshot, ranked, provenance)`.
- Produces: unchanged public signature; deterministic metadata merge behavior for existing scan module nodes.

- [ ] **Step 1: Write failing cap-overflow test**

Add `scan_metadata_cap_overflow_preserves_adapter_entries_and_drops_scan_cache`: existing module node has 49 `adapter.aNN` entries plus stale `scan.extractor`; fresh scan node has `scan.extractor` and `scan.controls`. After `apply_candidate_edges`, assert all 49 adapter entries remain, no key starts with `scan.`, and validation passes.

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --locked candidates::tests::scan_metadata_cap_overflow -- --nocapture`
Expected: FAIL because stale `scan.extractor` remains.

- [ ] **Step 3: Add exact-fit and stale-cache clearing tests**

Add tests proving: 48 adapter entries plus two fresh scan entries fit exactly and are all preserved; and a fresh scan node with no `pluginData` clears old `scan.*` entries while preserving adapter entries.

- [ ] **Step 4: Run tests to verify they fail or expose current behavior**

Run the three focused test filters. Expected: overflow and stale-clearing fail; exact-fit may pass before implementation and is retained as a boundary guard.

- [ ] **Step 5: Implement all-or-none merge**

In `apply_candidate_edges`, collect existing non-`scan.*` entries into an adapter map. If adapter entries plus the complete fresh scan map fit within 50 entries, append all scan entries. Otherwise append none. Write the resulting map or remove empty `pluginData`.

- [ ] **Step 6: Run focused and nearby tests**

Run: `cargo test --locked candidates::tests::scan_metadata -- --nocapture` and `cargo test --locked candidates::tests::conflicting_scan_node_ids -- --nocapture`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/candidates.rs
git commit -m "make scan metadata refresh all-or-none"
```

### Task 2: Document metadata authority and cap behavior

**Files:**
- Modify: `docs/local-model-candidate-mapping.md`
- Modify: `docs/mapping-contract.md`
- Modify: `docs/rpd.md`

**Interfaces:**
- Consumes: Task 1 behavior.
- Produces: user-facing contract stating adapter priority, all-or-none scan cache semantics, and scan bundle/edge provenance as ranking authority.

- [ ] **Step 1: Update contract and milestone docs**

State that fresh scan metadata is copied only when the complete set fits without evicting adapter metadata; otherwise all scan cache entries are omitted. Mark the metadata-cap limitation addressed, while keeping render/dataflow, human timing, independent proof, and release evidence open.

- [ ] **Step 2: Inspect docs for overclaiming**

Confirm docs do not claim generalized precision, human timing, independent real-project proof, or automatic confirmation.

- [ ] **Step 3: Commit**

```bash
git add docs/local-model-candidate-mapping.md docs/mapping-contract.md docs/rpd.md
git commit -m "document scan metadata cap policy"
```

### Task 3: Full verification and review

**Files:**
- Modify: any defects found during verification or review

**Interfaces:**
- Consumes: Tasks 1-2.
- Produces: verified branch ready for PR.

- [ ] **Step 1: Run full verification**

Run: `cargo test --locked`, `cargo build --locked`, `node tests/candidate-mapping-acceptance.mjs`, `cargo clippy --locked --all-targets -- -D warnings`, `npm --prefix web test`, `npm --prefix web run build`, `node tests/cli-http-parity.mjs`
Expected: all exit 0.

- [ ] **Step 2: Inspect diff for trust-boundary regressions**

Confirm no target execution, no automatic confirmation, no real project artifacts, no dependency changes, and no schema-version change.

- [ ] **Step 3: Review branch and commit fixes if needed**

Use a focused commit message such as `fix metadata policy review findings`.

## Self-review notes

- The spec's adapter-priority, all-or-none, stale-cache, exact-fit, trust-boundary, compatibility, and documentation requirements each map to a task.
- The plan intentionally does not migrate existing artifacts or change validation schema.
- Human reviewer timing, independent real-project proof, render/dataflow provenance, and release packaging remain outside scope.
