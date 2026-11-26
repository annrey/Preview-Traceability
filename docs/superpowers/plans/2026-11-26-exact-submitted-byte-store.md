# Exact Submitted-Byte Finding Store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist each submitted finding's exact UTF-8 bytes and make every store reader derive list/detail/archive/review data from those verified bytes, while preserving legacy envelopes.

**Architecture:** Keep the existing content-addressed local store and atomic writes. Add envelope version 2 with a `submittedJson` string, a verified-read helper in `src/findings.rs`, and use that helper in HTTP list/detail/archive plus CLI envelope review. Legacy `{finding,meta}` records remain readable as `legacy-unrehashable`; damaged v2 records fail explicitly instead of falling back to cached metadata.

**Tech Stack:** Rust, serde_json, Axum, existing Node/browser tests where response shape is affected.

**Spec:** `docs/original-run-receipt-design.md`, especially sections 6, 7, 8, and 9. This plan implements only implementation-order row 1; finding schema v2 decoding and browser frozen-run drafting are later slices.

## Global Constraints

- Preserve the non-invasive mapping boundary and use synthetic material only.
- Keep `findingId = SHA-256(submitted finding bytes)`.
- New writes use one envelope file per ID with `envelopeVersion: 2` and `submittedJson` containing the exact UTF-8 request text.
- A readable historical `{finding, meta}` envelope holding a v1 finding reports `findingIntegrity: "legacy-unrehashable"` and remains readable.
- A new envelope whose submitted bytes are missing, unreadable, unparsable, or hash-mismatched is damaged; cached title/anchor/parsed finding cannot rescue it.
- For a bound finding, use the digest from the parsed anchor to select and rehash the archive. For an unbound finding, the stored bundle association can locate bytes, but bundle status stays `legacyUnverified`.
- Accept a mixed-case 64-hex bundle digest by digest value at lookup and save boundaries; normalize only the lookup/storage key.
- Do not implement finding schema v2, `runReceipt`, browser frozen-run selection, or machine-readable CLI failures in this slice.

## Review Focus

- Unicode escapes, CRLF, whitespace, and a trailing newline inside `submittedJson` must round-trip byte-for-byte and hash to distinct IDs when bytes differ.
- A retry after a lost acknowledgement must recover the original ID without a second write; changed bytes create their own ID rather than overwrite.
- A damaged v2 envelope must appear as damaged in list and fail detail/archive/CLI review distinctly from a missing finding.
- A cached title/snapshot/object/bundleDigest that disagrees with verified bytes must not control readback or archive selection.
- Uppercase and lowercase spellings of the same bundle digest must select the same archive key without rewriting the submitted finding bytes.

---

### Task 1: Write and verify v2 envelopes with exact submitted bytes

**Files:**
- Modify: `src/findings.rs:175-227`
- Test: `src/findings.rs` test module

**Interfaces:**
- Produces: `pub enum FindingIntegrity { Rehashed, LegacyUnrehashable }` with `pub fn as_str(&self) -> &'static str` returning exactly `"rehashed"` or `"legacy-unrehashable"`
- Produces: `pub struct FindingReadback { pub envelope: Value, pub finding: Value, pub meta: Value, pub finding_bytes: Option<Vec<u8>>, pub bundle_digest: String, pub integrity: FindingIntegrity }`
- Produces: `pub fn read_finding(root: &Path, id: &str, sha256: impl Fn(&[u8]) -> String) -> Result<FindingReadback, LoadError>`
- Keeps: `save_finding(root, finding_bytes, bundle_digest, bundle_bytes, sha256) -> Result<String, String>`
- Keeps: `load_finding(root, id) -> Result<Value, LoadError>` as the raw-envelope compatibility helper for existing callers during migration.

- [ ] **Step 1: Write failing store tests**

Add tests in `src/findings.rs`:

```rust
#[test]
fn new_envelope_preserves_exact_submitted_bytes() {
    // save a v1 finding serialized with two spaces, CRLF, a Unicode escape,
    // and a trailing newline; load the envelope and assert:
    // envelopeVersion == 2, submittedJson.as_bytes() == original bytes,
    // meta.findingId == sha256(original bytes)
}

#[test]
fn byte_equivalent_json_with_different_whitespace_gets_distinct_ids() {
    // two findings with identical parsed values but different whitespace
    // produce different IDs and both round-trip exactly
}

#[test]
fn mixed_case_bound_digest_uses_same_archive_key_without_rewriting_bytes() {
    // bundleSha256 uppercase in submitted bytes, archive path lowercase;
    // save succeeds and submitted bytes remain uppercase
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test findings::tests --locked`
Expected: FAIL because `envelopeVersion`/`submittedJson` are absent or uppercase digest is rejected.

- [ ] **Step 3: Implement v2 envelope writing**

In `save_finding`, keep the existing parse/anchor validation. Compare a bound digest with `bundle_digest` using `eq_ignore_ascii_case`; use `bundle_digest.to_ascii_lowercase()` as the archive/storage key. Write:

```json
{
  "envelopeVersion": 2,
  "submittedJson": "<exact request text>",
  "meta": {
    "findingId": "...",
    "bundleDigest": "<normalized digest>",
    "snapshotId": "...",
    "objectId": "...",
    "title": "..."
  }
}
```

Use `String::from_utf8(finding_bytes.to_vec())` or reject invalid UTF-8 before constructing `submittedJson`; do not re-serialize the finding as the submitted bytes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test findings::tests --locked`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/findings.rs
git commit -m "store exact submitted finding bytes"
```

### Task 2: Add verified readback for new and legacy envelopes

**Files:**
- Modify: `src/findings.rs:229-289`
- Test: `src/findings.rs` test module

**Interfaces:**
- Consumes: v2 envelopes and `FindingIntegrity`/`FindingReadback` from Task 1.
- Produces: verified-read semantics used by HTTP and CLI tasks:
  - v2 valid: `integrity == Rehashed`, `finding_bytes = Some(exact bytes)`, `finding` parsed from those bytes, `meta` derived from those bytes, `bundle_digest` from parsed `anchor.bundleSha256` when present else stored association.
  - v2 invalid/missing hash mismatch: `LoadError::Corrupt`.
  - legacy readable `{finding,meta}`: `integrity == LegacyUnrehashable`, `finding_bytes = None`, prior fields preserved.

- [ ] **Step 1: Write failing readback tests**

```rust
#[test]
fn readback_rehashes_v2_and_ignores_cached_metadata_drift() {
    // save; edit cached meta title/snapshot/object/bundleDigest;
    // read_finding still returns title/anchor from submitted bytes and
    // chooses bundle digest from the parsed anchor
}

#[test]
fn damaged_v2_submitted_bytes_are_corrupt_not_rescued_by_cache() {
    // alter submittedJson without updating filename; read_finding is Corrupt
}

#[test]
fn legacy_envelope_is_readable_but_unrehashable() {
    // hand-write old {finding,meta}; read_finding succeeds with
    // LegacyUnrehashable and finding_bytes None
}

#[test]
fn unknown_envelope_version_fails_explicitly() {
    // envelopeVersion 99 -> Corrupt mentioning unsupported version
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test findings::tests --locked`
Expected: FAIL because `read_finding` does not exist.

- [ ] **Step 3: Implement `FindingIntegrity`, `FindingReadback`, and `read_finding`**

Decode the outer envelope. If `envelopeVersion == 2`, require string `submittedJson`, hash its UTF-8 bytes, require equality with both the lookup ID and `meta.findingId`, strictly parse those same bytes as JSON, and derive display metadata from the parse. If no envelope version exists but `finding` and `meta` objects exist, return the legacy variant. Any other shape or unknown version is `LoadError::Corrupt` with a private, non-secret-repeating message.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test findings::tests --locked`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/findings.rs
git commit -m "verify stored finding bytes on readback"
```

### Task 3: Make HTTP list, detail, and archive selection use verified readback

**Files:**
- Modify: `src/main.rs:1366-1478`
- Modify: `web/src/finding-store.ts` only if response-shape tests require explicit tolerance for added `findingIntegrity`
- Test: existing Rust route tests in `src/main.rs` plus focused web tests if response parsing changes

**Interfaces:**
- Consumes: `read_finding` and `FindingIntegrity` from Task 2.
- Produces: HTTP detail responses keep existing top-level `finding` and `meta` fields and add top-level `findingIntegrity` (`"rehashed"` or `"legacy-unrehashable"`).
- Produces: list rows include `findingIntegrity`; damaged rows keep `damaged: true`.

- [ ] **Step 1: Write failing HTTP/store integration tests in `src/main.rs`**

```rust
#[test]
fn finding_detail_uses_verified_bytes_and_reports_integrity() {
    // save through save_finding; corrupt cached meta title;
    // GET-equivalent helper response still shows submitted title and
    // findingIntegrity == "rehashed"
}

#[test]
fn finding_bundle_uses_digest_from_verified_anchor_not_cached_meta() {
    // drift cached meta.bundleDigest; archive lookup still selects digest
    // from parsed anchor for a bound finding
}

#[test]
fn damaged_v2_detail_and_bundle_lookup_fail_instead_of_using_cache() {
    // corrupt submittedJson; detail/archive return the corrupt/damaged path
}
```

If route extraction is hard to unit-test directly, factor the response construction into small synchronous helpers and test those; do not add a network dependency.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test finding_ --locked`
Expected: FAIL because responses still trust cached `meta`.

- [ ] **Step 3: Update list/detail/archive handlers**

`list_findings` in `src/findings.rs` uses `read_finding` per entry when possible: valid rows expose metadata derived from verified bytes plus `findingIntegrity`; unreadable/damaged entries remain damaged rows. `get_finding` constructs the legacy-compatible response envelope from `FindingReadback`, adds `findingIntegrity`, and computes `originalBundleAvailable` using `readback.bundle_digest`. `get_finding_bundle` uses the same digest selection. Do not remove existing `finding` or `meta` fields.

- [ ] **Step 4: Run focused tests and web tests**

Run: `cargo test finding_ --locked`
Expected: PASS

Run: `cd web && npm test`
Expected: 76 or more passing, 0 failing; add a focused parsing test only if the changed response shape requires it.

- [ ] **Step 5: Commit**

```bash
git add src/findings.rs src/main.rs web/src/finding-store.ts web/test 2>/dev/null || git add src/findings.rs src/main.rs
git commit -m "read findings from verified submitted bytes"
```

### Task 4: Make CLI envelope review consume submitted bytes and expose integrity

**Files:**
- Modify: `src/main.rs:875-965` and CLI `review` command call site around `src/main.rs:1206-1223`
- Test: `src/main.rs` review tests

**Interfaces:**
- Consumes: exact bytes represented in v2 envelopes from Task 1 and legacy envelopes from Task 2.
- Produces: CLI review of a stored v2 envelope uses `submittedJson` bytes as the finding input and emits top-level `findingIntegrity: "rehashed"` in the JSON report.
- Produces: CLI review of a legacy envelope retains current behavior and emits `findingIntegrity: "legacy-unrehashable"`.
- Bare downloaded findings omit `findingIntegrity`.

- [ ] **Step 1: Write failing CLI review tests**

```rust
#[test]
fn review_v2_envelope_uses_submitted_bytes_and_reports_rehashed() {
    // metadata title differs; report finding title is submitted title;
    // findingIntegrity == "rehashed"
}

#[test]
fn review_legacy_envelope_reports_legacy_unrehashable() {
    // old {finding,meta} input still reviews; integrity label present
}

#[test]
fn review_damaged_v2_envelope_is_invalid_input() {
    // altered submittedJson under mismatched meta/filename is not reviewed
}

#[test]
fn bare_finding_report_omits_finding_integrity() {
    // existing bare-finding output has no findingIntegrity member
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test review_ --locked`
Expected: FAIL because envelopes are unwrapped through parsed `finding` and no integrity field exists.

- [ ] **Step 3: Implement review input normalization**

Add a small helper near `review`:

```rust
enum FindingInput<'a> {
    Bare(&'a [u8]),
    StoreEnvelope { bytes: Vec<u8>, integrity: FindingIntegrity },
}

fn normalize_review_input(finding_bytes: &[u8], expected_store_id: Option<&str>) -> Result<(FindingInput<'_>, Finding), ReviewError>
```

It must distinguish bare malformed JSON from an envelope. For v2 envelopes, use the exact `submittedJson` bytes and check the hash against `meta.findingId` plus `expected_store_id` when the input filename supplies a 64-hex stem. For legacy envelopes use the existing parsed `finding` fallback; for unsupported versions return invalid input. Add `finding_integrity: Option<FindingIntegrity>` to `ReviewReport` with `skip_serializing_if = "Option::is_none"`.

- [ ] **Step 4: Run review tests and parity**

Run: `cargo test review_ --locked`
Expected: PASS

Run: `node tests/cli-http-parity.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/main.rs
git commit -m "review stored findings from submitted bytes"
```

### Task 5: End-to-end store regression and documentation handoff

**Files:**
- Modify: `src/findings.rs` tests or integration tests as needed
- Modify: `docs/original-run-receipt-design.md` status note only if implementation state is now partially delivered
- Test: full repository checks

**Interfaces:**
- Consumes: all prior tasks.
- Produces: evidence for exact byte recovery, legacy compatibility, damaged-record behavior, digest normalization, and regression-free baseline.

- [ ] **Step 1: Add the remaining byte-level regression matrix**

Cover these cases in Rust tests, using synthetic fixtures only:

1. Retry identical bytes after a lost acknowledgement: same ID, one stored file.
2. Vary whitespace, CRLF, or a Unicode escape while preserving parsed value: distinct IDs, exact round-trip for each.
3. New envelope with altered or missing `submittedJson`: damaged list row; detail/archive/CLI fail.
4. Genuine legacy envelope: readable as `legacy-unrehashable`; reading does not rewrite it.
5. Bound digest uppercase/lowercase selects same archive while submitted bytes remain unchanged.

- [ ] **Step 2: Run full verification**

Run:

```bash
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo build --locked
node tests/cli-http-parity.mjs
cd web && npm test && npm run build
```

Expected: all exit 0; record exact counts.

- [ ] **Step 3: Update implementation-status documentation narrowly**

In `docs/original-run-receipt-design.md`, change only the status/implementation-order wording that exact-byte storage now satisfies. Do not claim finding v2 receipt decoding, browser frozen draft, or V2 milestone sign-off.

- [ ] **Step 4: Commit**

```bash
git add src/findings.rs src/main.rs docs/original-run-receipt-design.md docs/superpowers/plans/2026-11-26-exact-submitted-byte-store.md
git commit -m "document exact-byte store verification"
```

## Self-review notes

- Spec coverage: this plan covers design sections 6 and the exact-byte/legacy/digest controls needed before finding v2. It deliberately leaves schema v2, runtime evidence, browser behavior, and end-to-end browser restart acceptance to later plans.
- Type consistency: `FindingIntegrity`, `FindingReadback`, and `read_finding` are the only new cross-task interfaces.
- Negative cases: hash mismatch, cache drift, malformed legacy/unknown envelopes, digest case, retry, and byte-variant IDs all have explicit tests.
