# Original-run receipt design draft

**Status:** decision draft, not approved or implemented

**Baseline:** main [`d1b20ac`](https://github.com/annrey/Preview-Traceability/commit/d1b20ac) after [#34](https://github.com/annrey/Preview-Traceability/pull/34), [#35](https://github.com/annrey/Preview-Traceability/pull/35), and [#36](https://github.com/annrey/Preview-Traceability/pull/36)

**Purpose:** close the next V2 gap without overstating execution evidence.

## 1. Problem

A finding can currently carry `anchor.runId` and `anchor.candidateId`, but those values are only identifiers:

- the assembly run lives only in browser memory;
- the exported finding does not contain the observed cells, candidate outcomes, installed candidate, or occupied cells;
- the Rust CLI validates identifier shape but does not resolve or authenticate the identifiers;
- after reload or restart there is no way to tell whether a later run resembles the original observation;
- the identifiers reuse deterministic labels such as `local-run-001` across browser sessions, so even the identifier is weak evidence of a distinct run.

The gap is not merely missing UI copy. The handoff lacks a durable representation of what was observed when the finding was authored.

## 2. Goal and non-goals

### Goal

A reviewer must be able to distinguish, as separate outcomes:

1. no runtime reference was supplied;
2. a runtime reference exists but no original-run receipt was supplied;
3. a self-reported original-run receipt is present and consistent with the anchor;
4. a supplied receipt conflicts with the anchor or cannot support the claimed candidate;
5. a later reproduction exists and is separate evidence, never a reclassification of the original run.

### Non-goals

- No cryptographic proof that code executed.
- No claim that the synthetic assembly fixture is a target application runtime.
- No target instrumentation or hook implementation.
- No causal claim from runtime observation to source, agent action, or revision authorship.
- No general-purpose log ingestion in this slice.

The receipt is evidence transport and consistency checking, not attestation.

## 3. Recommended design: embedded, versioned, self-reported receipt

Add an optional `runReceipt` to a new finding schema version. Use schema version 2 only when the receipt is present; existing schema-version-1 findings remain valid and unchanged.

```json
{
  "schemaVersion": 2,
  "anchor": {
    "snapshotId": "v2",
    "objectId": "target:cta",
    "runId": "run-9f2e1f70-1f3f-4d67-9f1c-6a1b0dbddf6d",
    "candidateId": "A",
    "bundleSha256": "<64 lowercase hex>"
  },
  "runReceipt": {
    "schemaVersion": 1,
    "kind": "assembly-simulation",
    "provenance": "self-reported-workbench-observation",
    "capturedAt": "2026-11-25T09:30:00.000Z",
    "runId": "run-9f2e1f70-1f3f-4d67-9f1c-6a1b0dbddf6d",
    "snapshotId": "v2",
    "core": [[0, 0]],
    "installed": {
      "id": "B",
      "cells": [[1, 0], [2, 0]]
    },
    "occupied": [[0, 0], [1, 0], [2, 0]],
    "observations": [
      {
        "candidate": {"id": "A", "cells": [[0, 0], [1, 0]]},
        "result": "overlap",
        "overlaps": [[0, 0]]
      },
      {
        "candidate": {"id": "B", "cells": [[1, 0], [2, 0]]},
        "result": "placed",
        "overlaps": []
      }
    ]
  },
  "title": "Candidate A overlap is easy to miss",
  "reproduction": "Open v2, run Auto-assemble, inspect candidate A.",
  "expected": "The rejection reason is visible before placement.",
  "actual": "The result requires manual inspection."
}
```

### Field rules

- `runReceipt.kind` starts with exactly one supported value: `assembly-simulation`.
- `runReceipt.runId` must match `anchor.runId` when both are present.
- `runReceipt.snapshotId` must match `anchor.snapshotId` when both are present.
- If `anchor.candidateId` is present, that candidate must appear in `runReceipt.observations`.
- `installed`, when present, must identify an observed candidate whose result is `placed`; a rejected or unevaluated candidate is never installed.
- `result` is limited to the existing assembly outcomes: `overlap`, `no-edge-contact`, `placed`.
- Cell arrays are bounded and validated as integer coordinate pairs.
- `capturedAt` is the author machine's self-reported clock, not trusted time.
- `provenance` is fixed and displayed verbatim enough to prevent misreading: `self-reported-workbench-observation`.
- Unknown fields remain rejected. Unsupported receipt kinds or receipt schema versions are explicit failures, not silently ignored.

### Why embedded is the recommended carrier

| Option | Portable in one finding? | Survives reload? | Can be consistency-checked by CLI? | Main weakness |
| --- | --- | --- | --- | --- |
| A. Embed in finding JSON | Yes | Yes, with finding persistence | Yes | Self-reported; schema-version work required |
| B. Separate receipt in workbench store | No, unless a second file is handed off | Yes locally | Only if both artifacts are supplied | Easy to lose or mismatch the companion artifact |
| C. Add receipt as bundle evidence node | No, not naturally tied to one finding | Yes, but mutates the reviewed artifact | Indirectly | Confuses immutable artifact evidence with per-finding observation |
| D. Explicit status only, no receipt | Yes | Yes | Only reports absence | Does not close original-vs-reproduction distinction |

Embedding is the smallest design that keeps author → export → agent handoff → readback in one artifact. A future store-side copy can still be added, but it should not be the only carrier.

## 4. Runtime evidence outcomes

Rust `review` should add a separate `runtimeEvidence` object. It must not be folded into `linkStatus` or `bundleVerification`.

| Condition | `runtimeEvidence.status` | CLI behavior |
| --- | --- | --- |
| No `runId`, no receipt | `notReferenced` | Exit 0 if the rest of review succeeds |
| `runId` present, no receipt | `receiptUnavailable` | Exit 0; explicit original-run content is unavailable |
| Receipt present and consistent | `selfReportedConsistent` | Exit 0; consistency only, never execution proof |
| Well-formed receipt conflicts with anchor/candidate/install | `receiptInconsistent` | Exit 0 with the conflict reported separately |
| Receipt malformed, unsupported kind/version, or impossible field shape | no report; invalid finding | Nonzero, because the input cannot be interpreted safely |
| Receipt present without `anchor.runId` | `receiptInconsistent` or invalid input; decision needed below | Must never be treated as consistent |

Example successful report fragment:

```json
"runtimeEvidence": {
  "status": "selfReportedConsistent",
  "runId": "run-9f2e1f70-1f3f-4d67-9f1c-6a1b0dbddf6d",
  "candidateId": "A",
  "receiptKind": "assembly-simulation",
  "receiptSummary": {
    "observationCount": 2,
    "installedCandidateId": "B",
    "candidateResult": "overlap"
  },
  "limits": "Self-reported authoring receipt checked for internal consistency only. It does not prove execution, target behavior, source authenticity, or causality."
}
```

The report may continue to echo the finding itself, as it already does. The summary exists so an agent does not need to infer meaning from raw receipt fields.

## 5. Browser behavior

1. Auto-assemble run IDs become cryptographically random or UUID-like, not `local-run-001` counters reused after reload.
2. When the user selects a runtime reference, the current in-memory run is snapshotted into the finding at export/save time.
3. The UI labels it as an original authoring receipt, not a replay and not execution proof.
4. The receipt is included in both **Download finding JSON** and **Save to workbench** so the two paths do not diverge.
5. Saved-finding readback displays:
   - receipt present and consistent;
   - receipt absent/not supplied;
   - receipt inconsistent;
   - or legacy finding with identifier-only reference.
6. Starting or resetting Auto-assemble after a finding is saved creates a separate later run. It never mutates or upgrades the saved original receipt.
7. Archived-finding readback continues to say it is byte-verified bundle readback, not original-run replay.

## 6. Persistence integrity dependency

Embedding a receipt makes alteration resistance more important. The current store computes the finding ID from the submitted bytes, but the stored envelope contains a parsed/reserialized JSON value rather than a byte-exact copy of the original finding. That means later readback cannot independently recompute the original submitted-byte hash from the envelope alone.

This is a pre-existing store limitation, but it directly affects a receipt whose value is “the original observation did not change.”

Two possible fixes:

| Fix | Effect | Cost |
| --- | --- | --- |
| D1. Canonicalize findings before hashing and store canonical bytes | Stable semantic IDs independent of formatting | Changes finding-ID semantics; migration/compatibility design needed |
| D2. Store the exact submitted finding bytes alongside metadata | Preserves existing IDs and enables direct rehash verification | Internal store format becomes slightly more complex |

**Recommendation for this milestone:** D2. It is smaller and avoids redefining existing finding IDs. Canonicalization can be part of the broader V3 schema/migration work.

Readback should recompute the hash from the exact stored bytes and treat mismatch as damaged/corrupt, not as a valid original receipt.

Legacy envelopes written before exact-byte retention do not contain enough information for that rehash. They must be a distinct `legacy-unrehashable` integrity state: neither corruption nor proof that the receipt is unchanged. They must not be silently rewritten to a new ID; if the user exports or saves the finding again, the new bytes can use the hardened format under their own ID.

## 7. Compatibility and schema versioning

- Existing schema-version-1 findings remain accepted.
- A version-1 finding with `runId` but no receipt reports `receiptUnavailable`; this is an explicit, valid outcome.
- A version-2 finding is used when `runReceipt` exists.
- Existing old binaries fail closed on a version-2 finding, but because strict field decoding currently runs before version handling they may report only a generic schema mismatch rather than a version-specific error. New version-aware binaries must check the version before unknown-field strictness, or otherwise report unsupported versions explicitly; silently dropping the receipt is not acceptable.
- The workbench store accepts both supported finding versions.
- No bundle schema migration is required for this slice.
- Evidence-node `check` records remain separate: they record checks about revisions, not authoring-time runtime observations.

## 8. Negative cases required

Automated tests must cover at least:

1. version-1 finding without runtime reference → `notReferenced`;
2. version-1 finding with `runId` but no receipt → `receiptUnavailable`;
3. valid version-2 receipt matching run, snapshot, candidate, and installed candidate → `selfReportedConsistent`;
4. receipt `runId` differs from anchor → `receiptInconsistent`;
5. receipt `snapshotId` differs from anchor → `receiptInconsistent`;
6. anchor candidate absent from receipt observations → `receiptInconsistent`;
7. installed candidate not present in observations, or present only as `overlap`/`no-edge-contact` → `receiptInconsistent`;
8. malformed coordinate shape, unsupported result, unsupported receipt kind, or unsupported receipt schema → nonzero invalid finding with a version/kind-specific error where the input shape permits one;
9. unknown fields still rejected;
10. receiptless findings continue to work exactly as before;
11. a new browser run after saving does not alter the stored finding;
12. edited stored receipt bytes are detected as corrupt rather than read back as original;
13. downloaded JSON and saved-to-workbench JSON carry the same receipt semantics;
14. a legacy envelope without exact original bytes reports `legacy-unrehashable`, distinctly from both a successful rehash and a damaged exact-byte envelope.

Browser validation, if this design is approved, should show original readback after reload/restart and a fresh reproduction remaining visibly separate. A synthetic negative should use a mismatched or missing receipt rather than relying only on copy inspection.

## 9. Implementation order if approved

1. Harden finding-store readback to preserve/rehash exact submitted bytes.
2. Add the TypeScript receipt type, validation, UUID-like run IDs, and export/save embedding.
3. Add Rust schema-version-2 parsing, receipt consistency checks, and `runtimeEvidence` output.
4. Add saved-finding UI status/readback copy.
5. Update CLI/HTTP parity and docs, keeping all trust-limit wording explicit.
6. Browser-test the durable loop only after the automated and CLI/HTTP negatives pass.

## 10. Decisions needed before implementation

1. **Receipt carrier:** approve embedded `runReceipt` in finding schema v2?
2. **Inconsistent receipt semantics:** should anchor/receipt mismatch be exit 0 with `receiptInconsistent`, or nonzero invalid finding?
3. **Store hardening:** use exact-submitted-byte storage now (recommended), or defer integrity hardening?
4. **Receipt inclusion:** automatic whenever a runtime reference is selected (recommended for the synthetic assembly flow), or behind an explicit checkbox?

## 11. Recommended answers

- Carrier: **embedded v2 receipt**.
- Mismatch: **exit 0 with `receiptInconsistent`**, because bundle/object resolution and runtime evidence are independent outcomes; malformed or unsupported receipt shape remains nonzero.
- Store: **exact-submitted-byte storage now**.
- Inclusion: **automatic with the selected runtime reference**, because the synthetic assembly receipt contains no target secrets and selecting the reference already expresses intent to hand off that run context.
