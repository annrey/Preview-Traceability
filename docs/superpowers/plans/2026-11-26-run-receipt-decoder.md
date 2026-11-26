# Run receipt decoder implementation plan

**Goal:** implement design row 2: version-aware Rust decoding and receipt checks shared by standalone review, stored-envelope review, and HTTP readback, while preserving all v1 behavior.

**Scope:** finding schema v2 with embedded `runReceipt`; strict duplicate/unknown member rejection; receipt consistency verdicts; `runtimeEvidence` in reports; malformed input fails before save/report; inconsistent but well-formed receipts review with exit 0. Out of scope: browser frozen draft, later-reproduction comparison unless needed by existing interface, end-to-end browser acceptance.

**Tasks:**
1. Add failing Rust fixtures/tests for valid v2 consistent receipt, contradictory occupied cells, anchor/run/snapshot mismatch, duplicate or unknown member, over-limit arrays/cells, malformed coordinates, unsupported kind/provenance/version/result, and legacy v1 `notReferenced`/`receiptUnavailable`.
2. Implement typed strict finding v1/v2 decoding from exact bytes in the review path. Preserve strict duplicate-key behavior and private-content error redaction.
3. Implement receipt semantic checks from design section 3: coordinate-set comparison, overlap/no-edge-contact/placed rules, first placement, installed/occupied consistency, per-candidate row agreement, anchor receipt ID matching.
4. Add `runtimeEvidence` to review reports: v1 no run `notReferenced`; v1 run-only `receiptUnavailable`; valid v2 `selfReportedConsistent` with run/candidate/summary/limits; well-formed conflict `receiptInconsistent` with JSON pointers. Omit no runtime result for malformed input because review fails before report.
5. Ensure POST save rejects malformed v2 but accepts well-formed inconsistent v2; stored-envelope CLI review uses exact bytes and keeps `findingIntegrity`.
6. Run full verification: cargo test/clippy/build, parity, web tests/build. Commit and PR.

Use synthetic fixtures only. Do not implement browser behavior in this slice.
