# Independent UX review: overlap selection and evidence comparison

**Date:** 2026-11-25  
**Product baseline:** [`e82b02f`](https://github.com/annrey/Preview-Traceability/tree/e82b02f5535a33559d52993541e7e13ff0b7d455) · **Scope:** Review, UX and acceptance only. No product implementation is changed by this record.

Open [the editable draw.io board](2026-11-25-stepwise-review.drawio) in diagrams.net. It shows two distinct tracks: identifying the selected object through export and readback, and deciding whether the evidence actually supports that object.

## Review record

|Step|Outcome|Scope and evidence|
|---|---|---|
|Resolve the overlap|Verified in a pure function|Using the [synthetic capture](https://github.com/annrey/Preview-Traceability/blob/e82b02f5535a33559d52993541e7e13ff0b7d455/examples/captured-orders.bundle.json) and [hit test](https://github.com/annrey/Preview-Traceability/blob/e82b02f5535a33559d52993541e7e13ff0b7d455/web/src/capture.ts), native coordinate (620, 312) returns draft and ready, even when input order is reversed.|
|Choose ready in the browser|Not run in this review|The earlier [A4 browser receipt](https://github.com/annrey/Preview-Traceability/pull/24#issuecomment-7149950532) covers the shared region and opening the draft finding editor. It is not evidence of exporting ready.|
|Build a finding and verify the byte identity control|Verified in a pure function|Given ready as input, [finding creation](https://github.com/annrey/Preview-Traceability/blob/e82b02f5535a33559d52993541e7e13ff0b7d455/web/src/finding.ts) retains `target:review-ready`, `captured-orders-v1`, and the original digest. Appending a byte changes the digest. This test does not establish what browser selection emitted.|
|Download and read back with Rust|Not run in this review|On the exact original bundle, expect the ready anchor and matching digest. Runtime behavior still needs its own receipt.|
|Classify single-edge evidence|Verified in a pure function|The [comparison derivation](https://github.com/annrey/Preview-Traceability/blob/e82b02f5535a33559d52993541e7e13ff0b7d455/web/src/compare.ts#L92-L150) distinguishes confirmed support, candidate association and adjacent context individually after [PR #30](https://github.com/annrey/Preview-Traceability/pull/30).|
|Classify mixed attachments|Failed in a pure function|On the pinned baseline, adding a documentation edge to the same evidence node can leave the row classified as adjacent, both with a confirmed support edge in the tested ordering and with unresolved support. This is a function-level finding, not a browser rendering result.|

The run also passed 13 existing TypeScript tests. No browser or Rust end-to-end check was run in this review. [PR #31](https://github.com/annrey/Preview-Traceability/pull/31) was open when checked; evaluate the affected cases again against its actual merged revision, not against the proposal text.

## UX acceptance for the next review

- **Choice must survive handoff.** In Mark mode, select ready from the shared region, export, and use Rust `review` with the original bytes. A reviewer opening the finding should identify ready rather than draft without guessing from the shared caption.
- **A record may play more than one role.** Test support-only, documentation-only, confirmed support plus documentation, and unresolved support plus documentation. A candidate link must stay visible as a candidate, but it must never count as confirmed support. Use wording that names which relationship was checked.
- **Absence must be described narrowly.** If a historical context record lacks a structured check, say “No check recorded.” Reserve “Not run” for an explicitly identified check whose execution did not occur. Keep revision coverage and origin visible.

This record uses only synthetic data and public-to-the-project references. It follows the [stepwise review workflow](../stepwise-review.md).
