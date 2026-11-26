# Original-run receipt design draft

**Status** — Implemented for the built-in synthetic assembly simulation in [PR #42](https://github.com/annrey/Preview-Traceability/pull/42): exact submitted-byte storage, finding schema v2 receipt decoding, browser frozen-run drafting/shared serialization, later reproduction comparison, and browser/Rust restart acceptance. Complete V2 sign-off still requires release-candidate evidence.

**Reviewed baseline** — Main at `0c68284` on 2026-11-25. PR #37 merged the design draft and its RPD link. This revision still writes finding schema v1. [Main revision](https://github.com/annrey/Preview-Traceability/tree/0c68284e0aaf535244a88cfe45024cf7d32e69fd) · [PR #37 files](https://github.com/annrey/Preview-Traceability/pull/37/files)

## 1. Problem

The browser keeps one live assembly run per snapshot. A draft can reference a run and candidate by ID. Resetting the simulation clears both references on the next render. The export omits the observations and the CLI checks only the shape of the runtime IDs. [Run and reset](../web/src/views/assembly.ts) · [Draft and export](../web/src/views/finding.ts) · [Rust review](../src/main.rs)

**Observed on the baseline.** A headless Chromium 156 test selected `local-run-001` and candidate A on `v2` / `target:cta`, filled the draft, reset and ran again. Both runs rejected A at `[0,0]` and placed B at `[1,0]` and `[2,0]`. After `local-run-002`, the text remained and both selectors were empty. The download matched the POST body byte for byte and its SHA-256 matched the saved ID. After a server restart, a fresh browser reopened the object. Rust reviewed both the download and the stored envelope against the archived bundle. Both reports confirmed the bundle match. The saved finding omitted the run ID, candidate ID and observations.

## 2. Scope and ownership

“Original” identifies the workbench simulation the reviewer selected while writing the finding. Its receipt can explain a rejection or placement. Evidence of target execution, source causality or agent authorship would have to come from another source. This milestone uses the built-in fixture and the workbench's local store.

| Owner | Responsibility in the proposed flow |
| --- | --- |
| Browser | Copy the selected `AssemblyRun` into the draft. Serialize the edited finding once for Download or Save. On readback, render the results returned by Rust. [Assembly model](../web/src/assembly.ts) · [Finding editor](../web/src/views/finding.ts) |
| Rust store | Recover the submitted bytes and check their ID. Supply the parsed finding to list, detail and archive lookup. Preserve the HTTP client's existing `finding` and `meta` fields. [Store](../src/findings.rs) · [Browser client](../web/src/finding-store.ts) |
| Rust review | Decode each supported finding version strictly from its bytes. Use the same decoder for POST, CLI files and stored findings. Compute receipt consistency once for CLI and HTTP consumers. Reuse the existing bundle and object checks and direct-link classification. [Review and routes](../src/main.rs) |

The browser can validate form fields locally. A standalone browser download needs no server round trip. The saved-finding UI and agents consume Rust's evidence verdicts. The [design references](design-references.md#finding-receipt-decisions) show the precedent for each boundary.

## 3. Finding and receipt format

Use finding schema v2 for a finding with an embedded `runReceipt`. It carries the reviewer's self-reported observation from the workbench simulation selected while writing the finding. Object-only findings and older identifier-only findings use schema v1. The finding remains the only handoff file in addition to the reviewed bundle. The example below is bound to the [synthetic demo bundle](../examples/demo.bundle.json).

```json
{
  "schemaVersion": 2,
  "anchor": {
    "snapshotId": "v2",
    "objectId": "target:cta",
    "runId": "run-9f2e1f70-1f3f-4d67-9f1c-6a1b0dbddf6d",
    "candidateId": "A",
    "bundleSha256": "db28581e3c5848a7b70be1edf8a3988a394b83d5c008826eaf7ea45f4b4b9251"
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

### Decode the shape

- Finding v2 requires `anchor.runId` and `runReceipt`. Receipt schema v1 requires the fields shown above except `installed`, which the writer omits when nothing was placed. Use the existing nonblank, 128-character ID limit for run, snapshot and candidate IDs.
- Accept kind `assembly-simulation`, provenance `self-reported-workbench-observation` and the three result values `overlap`, `no-edge-contact` and `placed`. Write `capturedAt` once when the run is created, as a UTC timestamp with milliseconds (`YYYY-MM-DDThh:mm:ss.sssZ`). It is display context.
- For this small receipt, allow up to 64 observations and 64 cells per cell array. A cell is a pair of signed 32-bit integers. The fixture uses two observations and at most three cells per array. Exceeding a limit or supplying an unknown or duplicate JSON member is invalid input. These bounds apply to the receipt alone.

### Check the decoded observation

- Match the receipt's run and snapshot IDs to the anchor. A named anchor candidate must occur in the observations. All rows for one candidate ID must agree on cells, result and overlap cells. Compare cell collections as coordinate sets. `observationCount` counts submitted rows.
- Check each rejection against the supplied cells. `overlaps` equals the intersection of candidate and core cells. A nonempty intersection gives `overlap`. With an empty intersection, sharing a horizontal or vertical edge gives `placed`, otherwise `no-edge-contact`. These are the fixture's existing placement rules. [Assembly algorithm](../web/src/assembly.ts)
- The first placed candidate ends evaluation. Its ID and cells must match `installed`. With no placement, omit `installed`. The occupied set must equal the core plus exactly the installed cells, or just the core when nothing was placed.

A disagreement here is `receiptInconsistent`. Preserve the supplied observation and identify the conflicting field paths. The alternatives to embedding the receipt are recorded in the [original carrier decision](https://github.com/annrey/Preview-Traceability/blob/06ecceadb3c35642a557e0d4d9bd6f78d4e92461/docs/original-run-receipt-design.md#why-embedded-is-the-recommended-carrier).

## 4. Runtime evidence outcomes

Rust `review` and browser readback should give distinct answers for **Original bundle match** (`bundleVerification`), **Authoring receipt consistency** (`runtimeEvidence`) and **Later reproduction**. Keep the resolved object and its `linkStatus` available. Each exit-0 case below assumes the bundle and object checks allowed the review to proceed.

| Condition | `runtimeEvidence.status` | CLI behavior |
| --- | --- | --- |
| v1 without a run reference | `notReferenced` | Exit 0 |
| v1 with a run ID only, optionally naming a candidate | `receiptUnavailable` | Exit 0. The original observations are unavailable. |
| v2 receipt satisfies the field and consistency rules | `selfReportedConsistent` | Exit 0. Include the original run ID and observation summary. |
| Well-formed v2 conflicts with its anchor, observations, installation or occupied cells | `receiptInconsistent` | Exit 0. Retain the resolved object and bundle result. Return the conflicting JSON Pointers in `runtimeEvidence.conflicts`, for example `["/runReceipt/occupied"]`. |
| Missing required field, malformed shape or unsupported kind/version | No runtime result | CLI exits nonzero. HTTP POST returns 422 before writing. A well-formed inconsistent receipt can be saved and read back. |

Example successful report fragment:

```json
{
  "bundleVerification": "verified",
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
    "limits": "Self-reported observation of the built-in workbench assembly simulation. Checks cover the internal consistency of this receipt."
  },
  "laterReproduction": { "status": "notSupplied" }
}
```

### An optional later run

Keep `review <bundle> <A>` as the ordinary handoff. The proposed comparison takes `--reproduction <B>` in the CLI or `?reproduction=<B-id>` on the existing `GET /api/findings/{A-id}` route. Both call the same Rust comparison with A first. Nothing about B is written into A.

| `laterReproduction.status` | Meaning |
| --- | --- |
| `notSupplied` | Only A was requested. Nothing is inferred about other runs. |
| `supplied` | B's own receipt is self-reported and consistent. Both findings bind to the same bundle digest, snapshot and object. A's anchor identifies one run (its receipt, if present, agrees on that ID) and B identifies a different run. Return B's `runId` and `receiptSummary` under `laterReproduction`. |
| `notComparable` | B was requested but could not be read, lacks a consistent receipt, or the bindings or distinct run IDs cannot be established. Put a readable explanation in `laterReproduction.reason`. |

Evaluate A first. If A's review succeeds, an unusable B changes only the comparison result. If A's bundle or object fails to resolve, use the existing review error. An explicitly supplied B can accompany an identifier-only A or an occupancy conflict in A. A later attempt may have a different outcome. Matching results and timestamps alone establish no association.

## 5. Browser behavior

1. Give each Auto-assemble run a fresh ID at creation by prefixing `crypto.randomUUID()` with `run-`. Two runs can produce identical observations.
2. **Freeze on selection.** When a reviewer selects a run, copy its ID, snapshot, capture time, core, observations, installation and occupied cells into the draft for that bundle, snapshot and object. Offer candidate choices from this frozen receipt. Resetting, starting another run or reopening the draft in the same page preserves the reference and selected candidate.
3. Show which run the draft references even while another run is on the board. Switching to that run or clearing the reference requires an explicit edit. Clear the old candidate on replacement and let the reviewer choose from the replacement receipt. Clearing the reference produces an ordinary v1 finding.
4. Build and serialize the completed draft through one path for **Download finding JSON** and **Save to workbench**. Use the same UTF-8 bytes, including whitespace and the trailing newline. For an unchanged draft, the downloaded bytes must equal the POST body and their SHA-256 must equal the acknowledged finding ID. Subsequent edits produce a new submission and cannot change a saved finding.
5. On archived readback, display the original authoring receipt and any separately supplied later reproduction with their own run IDs. The archived board is read-only. A reviewer can read the rejection reason and installed cells directly from the receipt.

## 6. Persistence integrity dependency

On the reviewed baseline, the store hashes the POST body, then writes a parsed finding and repeats its title and snapshot/object IDs in `meta`. Listing reads `meta` directly, the archive endpoint uses its bundle digest, and CLI review of a store file unwraps the parsed finding. Those readers lack the bytes needed to rehash the original submission. [Save, list and load](../src/findings.rs) · [HTTP and CLI readers](../src/main.rs) · [Browser saved list and detail](../web/src/views/finding.ts)

In a temporary store at `0c68284`, two submissions of the demo finding with different whitespace produced distinct IDs and identical parsed findings. Changing just the cached title of one test record made the HTTP list return the edited title while Rust review of the same envelope still returned the submitted title.

Keep `findingId = SHA-256(submitted finding bytes)`. For new writes, use one envelope file per ID with `envelopeVersion: 2`, a `submittedJson` string containing the exact UTF-8 request text, and the current `meta.findingId` and `meta.bundleDigest` store association. Escaping that string in the outer JSON preserves the inner whitespace, escapes and final newline. Decode the outer string, hash its UTF-8 bytes, then strictly parse those same bytes. This applies to both finding versions and retains the existing atomic file write.

| Stored record | Required readback |
| --- | --- |
| New envelope, bytes match the stored ID and the lookup key when supplied | Report `findingIntegrity: "rehashed"`. Derive title, claims and anchor from the verified bytes for list, detail, archive lookup and CLI envelope review. Build the existing HTTP `finding` and display metadata from this parse. |
| New envelope, submitted bytes missing, unreadable or hash mismatch | Surface a damaged row in the list and fail detail, bundle lookup and CLI envelope review. A cached title, anchor or parsed finding cannot rescue the entry. |
| Readable historical `{finding, meta}` envelope holding a v1 finding | Report `findingIntegrity: "legacy-unrehashable"` (“original submitted bytes unavailable for rehash”). Preserve the entry on read and same-ID retry. A fresh submission with different bytes gets its own ID and integrity result. |

The legacy shape has no envelope version or new byte field. An unknown envelope version fails explicitly. If a retry finds an intact legacy entry at the same ID, return its existing ID and keep its historical integrity label. For a bound finding, use the digest from the parsed anchor to select and rehash the archive. For an unbound finding the stored bundle association can locate bytes, but the bundle status stays `legacyUnverified`. A missing archive still permits reading the saved claims and receipt. Only a successful bundle check can say that the original bundle matched.

Use the same top-level `findingIntegrity`, `runtimeEvidence` and `laterReproduction` fields in finding-detail GET and CLI envelope review. Keep the existing `finding` and `meta` response fields on GET. A bare downloaded finding has no expected store ID, so its CLI report omits `findingIntegrity`. Preserve the POST acknowledgement and lost-response GET-by-ID recovery. The existing `/bundle` route distinguishes an absent archive (404), digest mismatch (409) and unreadable archive (500).

## 7. Planned compatibility and schema versioning

- Discriminate the finding version before strict decoding. Decode that variant from the original bytes so duplicate fields cannot disappear in a JSON map conversion. Unsupported versions get an explicit error. A malformed bare finding must never be retried as a permissive store envelope. Existing binaries may give a generic schema error for v2.
- Preserve v1's optional/null run and candidate handling, including the existing rule that a candidate requires a run. The writer emits lowercase hex. At every lookup, accept the CLI's existing mixed-case 64-hex bundle digest and compare by digest value. Normalize the lookup key only. On `0c68284`, the same uppercase digest in a v1 finding gives CLI `verified` and HTTP 422 against the original demo bundle.
- The bundle, finding, embedded receipt, store envelope and CLI report have separate version fields. The additive report stays at `schemaVersion: 1`. Read `finding.schemaVersion` for the finding format. Preserve the current fields, including `linkStatus` and `unconfirmedRecordIds`. An older report that omits `runtimeEvidence` has made no receipt assessment. Evidence-node `check` records continue to describe checks about a revision.

## 8. Acceptance on the synthetic assembly

### Two runs with the same result

1. Start the built-in demo with `preview-provenance serve` and a temporary `PREVIEW_TRACEABILITY_HOME`. Run Auto-assemble on snapshot `v2`. Mark `target:cta`, select the first run (Run A) and candidate A, and start writing. Record the first run ID and the observed overlap at `[0,0]`.
2. Before downloading or saving, reset and run again (Run B). Check that its ID differs, candidate A has the same rejection and candidate B occupies the same two cells. Finish the original draft. It must still show Run A, candidate A and the first receipt.
3. Download the finding and save it without editing. Compare the downloaded file with the actual POST body and hash the file independently. The bytes must match and the digest must equal the returned finding ID. Retain that ID. For the later-comparison check, explicitly switch the draft to Run B and save B as a separate finding.
4. Restart the workbench on the same store and open Run A's saved finding in a fresh browser session. Run Rust `review` against the archived bundle with both A's download and A's stored envelope. All three reads must identify `v2` / `target:cta`, Run A, candidate A's overlap and candidate B's placement at `[1,0]` and `[2,0]`.
5. First read A alone. Then explicitly supply the separately retained B as a comparison in each reader. Only the **Later reproduction** result should change, from “not supplied” to Run B. A's bytes, ID and authoring receipt must agree across both reads.

### A matching bundle with a contradictory receipt

Use the same bundle digest, object and run IDs as in a valid receipt. Remove `[2,0]` from `occupied` while leaving candidate B's installation and observation intact. Submit these well-formed finding bytes to the store under their own hash. In browser readback and Rust `review`, require a matching bundle, the resolved object, and `receiptInconsistent` identifying the occupancy conflict. Rust exits 0. Supplying the later successful Run B must leave that conflict visible.

**Baseline result at `0c68284`.** With this missing-cell input bound to the demo bundle, the current CLI exited 1 and the HTTP store returned 422. Receipt-aware readback is an acceptance target.

### Automated controls

Use one set of synthetic finding bytes across the Rust CLI and HTTP tests. Feed the HTTP results to the browser and check the visible labels. Reuse the repository's existing [CLI/HTTP parity runner](../tests/cli-http-parity.mjs) and [assembly fixture](../web/src/assembly.ts).

| Change one input at a time | Required result |
| --- | --- |
| Read v1 first without a run, then with a run ID and no receipt | `notReferenced`, then `receiptUnavailable`. Both findings resolve the object. |
| Omit `anchor.runId` or the receipt from v2. Try malformed coordinates, a duplicate or unknown member, or an unsupported result, kind or version. Exercise each 64-entry limit at and just above the bound. | CLI and POST use the same shape rules. Invalid input fails before a report or write. A supported value at the limit can proceed to consistency checking. |
| Change the receipt's run or snapshot ID, or name an unobserved anchor candidate | `receiptInconsistent`. Preserve the independent bundle and object results. |
| Give one candidate ID conflicting results, cells or overlap cells. Separately install a missing, rejected or differently shaped candidate. | `receiptInconsistent` with the offending candidate identified. A matching ID alone cannot establish placement. |
| Keep the IDs and claimed outcome but change the reported overlap cell or give a placed candidate only diagonal contact | `receiptInconsistent` identifies the false observation even when each candidate ID appears only once. |
| Request B with A's own run ID, another anchor, an inconsistent receipt or an unreadable finding | `laterReproduction.status` is `notComparable`. A's bundle, object, links and original receipt results match the review of A alone. |
| Add an extra occupied cell, omit an installed cell, or include an installed cell when there was no placement | `receiptInconsistent`. As positive controls, reordered cells represent the same set, and no placement with just the core occupied is consistent. |
| Keep submitted bytes intact and change cached title, snapshot, object or bundle digest | List, detail, archive selection and Rust envelope review all use the title and anchor from the verified bytes. |
| Alter or remove a new envelope's submitted bytes under the original key. Separately open a genuine legacy envelope. | The new record is damaged. The legacy record remains readable as `legacy-unrehashable` and retains its ID and contents after reading. |
| Retry identical bytes after a lost acknowledgement, then vary whitespace, CRLF or a Unicode escape while preserving the parsed value | Recovery uses the original ID. Each byte sequence gets its own hash and round-trips through `submittedJson` exactly. |
| Change only the letter case of a bound v1 bundle digest. Also exercise omitted and explicit null optional IDs. | CLI and HTTP resolve the same original bundle and preserve the submitted finding bytes. |
| Supply the wrong original bundle, then try a v1 finding with no bound digest | The first review fails bundle verification. The second remains `legacyUnverified`. Neither outcome establishes runtime evidence. |

## 9. Implementation and sign-off order

| Order | Deliverable | Evidence required before sign-off |
| --- | --- | --- |
| 1 | Exact submitted-byte storage and one read path for listing, detail, archive selection and CLI envelopes | Exercise new and legacy v1 records, metadata drift, byte damage and retries in a temporary store. |
| 2 | Version-aware Rust decoding and receipt checks shared by review and HTTP readback | Run the same valid, malformed and contradictory fixtures through standalone review, stored-envelope review and the API. Preserve existing bundle, object and link outcomes. |
| 3 | Browser run selection, frozen draft, shared serialization and separate readback results | Exercise reset, explicit replacement and clearing. Compare the download, POST body and acknowledged ID. |
| 4 | Browser-to-Rust handoff on one pinned build | Record both acceptance scenarios above with distinct run IDs, the finding ID, bundle digest and observed results after restart. |

Passing these checks closes the synthetic authoring-receipt slice. The complete V2 handoff still requires release-candidate evidence. The broader authoring, contract, real-project and packaging work is tracked in the [v1.0 milestone plan](rpd.md#milestone-order-toward-v10).
