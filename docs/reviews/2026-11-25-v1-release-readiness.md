# Preview-Traceability v1.0 release-readiness review

**Date:** 2026-11-25 · **Baseline:** [`e305826`](https://github.com/annrey/Preview-Traceability/tree/e305826e9a6498995f54ae8f9944e589d9c74638)  
**Recommendation: hold v1.0.** The project can review a supplied, pre-mapped artifact. First-time mapping and durable evidence handoff are not yet release-qualified. This is a point-in-time user-experience and engineering acceptance review, not a security audit or authorization to release.

## Evidence and boundaries

- Ran the repository's Node test command on eleven test modules and their dependencies retrieved from the pinned main revision: **67 passed, 0 failed**. Coverage includes assembly, canvas modes, capture geometry, findings, comparison, graph, path queries, impact, index, Mermaid binding and 3D layout. This was not a full build or browser replay.
- Independently tested main and two pinned PR modules using synthetic fixtures or mocked HTTP responses. PR status and CI are supporting records, not proof of behavior on main.
- Reviewed the [A3 browser-to-CLI receipt](https://github.com/annrey/Preview-Traceability/pull/23#issuecomment-7136141154), [A4 overlap receipt](https://github.com/annrey/Preview-Traceability/pull/24#issuecomment-7149950532), and [B1 comparison receipt](https://github.com/annrey/Preview-Traceability/pull/26#issuecomment-7152075603) as historical evidence. PR-triggered CI was green on inspected #28, #30 and #32 heads. No fresh Rust build, browser replay, real-project pilot or clean Windows install was conducted in this review.

## Release gate matrix

| RPD gate | Result at baseline | Evidence required to close |
|---|---|---|
| **V1 · First useful map within ten minutes** | **Partial.** [#28](https://github.com/annrey/Preview-Traceability/pull/28) supplies a TS/JS relative-import draft. [#29](https://github.com/annrey/Preview-Traceability/pull/29) is a separate candidate-confirmation proposal. Neither establishes first-time visual mapping. | Time an unfamiliar reviewer from choosing a capture and source subset to a confirmed symptom-to-source link and a usable finding. Record assistance and corrections, not just file and edge counts. |
| **V2 · Mark, export, hand off, reopen** | **Partial on main.** Historical browser checks cover selection and export, but drafts remain session-local. The durable store in [#32](https://github.com/annrey/Preview-Traceability/pull/32) was not on the baseline and has the acknowledgement gap below. | Choose the second same-caption target from an overlap, export, restart, and review the same target against the exact original bytes. Test wrong and legacy anchors, available and missing archive, and the absence of a runtime receipt. |
| **V3 · Trustworthy contracts** | **Not met.** Exact-byte review is implemented. Source resolution, stable machine-readable failures and demonstrated schema migration are not complete. A comparison can still hide a meaningful evidence relationship. | Shared negative cases for confirmed vs candidate, documented vs supported, missing check vs known unrun, invalid vs unavailable source, wrong vs absent digest, and legacy or unsupported schema. Preserve offline review and confirm each outward state. |
| **V4 · Real project and real agent export** | **Not established.** The [earlier Windows field report](../windows-workspace-field-report.md) demonstrates review value, not this complete gate. | One consented local workflow with a real symptom, real agent export, and a second reviewer who can reopen the same evidence unassisted. Keep the originals local and record only sanitized conclusions. |
| **V5 · Release engineering** | **Not established.** The [README.md](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/README.md#L21-L31) describes a multi-command source build. The server's asset lookup uses a compile-time manifest directory, and CI is Ubuntu-focused. | Start a portable package outside its source checkout on the promised platform. Check launch, assets, persistence and restart. Publish a version tag, release notes and a documented upgrade/rollback route that preserves local records. |

A5 hooks remain optional. None of this review requires instrumenting the target, adding engine-specific capture pipelines, expanding 3D, or replacing the existing CLI.

## Release blocking findings

### R1 · A document edge can mask a supporting association

**Observed:** A single confirmed support, unresolved support or documentation edge classified correctly. On the same evidence node, adding documentation to the confirmed or unresolved support case produced only `adjacent`. Independently repeated on the pinned main and PR #31 compare modules at `9815f6e`. This is a function-level result. See [web/src/compare.ts](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/web/src/compare.ts#L111-L150) and the [web/src/compare.ts](https://github.com/annrey/Preview-Traceability/blob/9815f6e37d932d2b064339e7fa13a5867f6342d7/web/src/compare.ts#L111-L150) on the branch.

Main also labels a historical record without a structured check “Not tested.” A missing check is not evidence that a planned test never ran. The #31 renderer introduces separate wording in [web/src/views/compare-panel.ts](https://github.com/annrey/Preview-Traceability/blob/9815f6e37d932d2b064339e7fa13a5867f6342d7/web/src/views/compare-panel.ts#L56-L75); this was inspected, not browser-tested.

**Accept when:** support-only, documentation-only, confirmed support plus documentation, and unresolved support plus documentation all preserve their actual meaning. Candidate support is visible but cannot count as confirmed. Test a historical record with no check alongside an explicitly named unrun check; both retain their revision scope.

### R2 · The Save result can acknowledge the wrong finding

**Observed in #32 (`1f81d05`):** a lost POST acknowledgement causes one GET, not a blind re-POST; a failed lookup stays uncertain. But a recovery lookup returning HTTP 200 with a non-finding body returns `saved`, and a successful POST acknowledgement carrying another ID also returns `saved`. Both were reproduced with mocked responses against the actual [web/src/finding-store.ts](https://github.com/annrey/Preview-Traceability/blob/1f81d05d148f8f8fb4f1644746addb09ac031aa2/web/src/finding-store.ts#L41-L87). Separately, the branch differentiates unreadable archives at its lookup boundary, while [src/findings.rs](https://github.com/annrey/Preview-Traceability/blob/1f81d05d148f8f8fb4f1644746addb09ac031aa2/src/findings.rs#L219-L257) can flatten an unreadable list to empty. The latter is a source observation only.

**Accept when:** match the acknowledgement and readback against the locally derived finding ID and intended anchor. A malformed, unrelated or unavailable response remains uncertain; no second write is issued until resolved. On restart distinguish an empty store from unreadable state and a present finding from a valid original bundle. Run save, lost response, same-ID retry, wrong response, restart and damaged-archive cases through the actual release candidate.

## Remaining implementation acceptance

### Authoring and safe defaults

The [src/scan.rs](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/src/scan.rs#L188-L239) scans selected TS/JS sources and skips symlinks in traversal; the [src/scan.rs](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/src/scan.rs#L288-L360) emits only inferred links and can include the selected root in the draft label. Keep draft output local. Distinguish a module locator from a verified symbol and candidate syntax from confirmed behavior. For confirmation, show the exact edge and changed snapshot, preserve its inferred origin, and retain the earlier bundle bytes. Do not make bulk confirmation part of the novice's default path. Review startup/empty/unsupported inputs without silently substituting the synthetic demo.

### Browser and CLI handoff

Run Mark on the actual overlap at native (620, 312), choose ready, download the finding, and verify the ready object, snapshot and exact original bundle using Rust. Test Escape and keyboard focus without creating unwanted marks; keep the 500 px prior browser receipt scoped to that width. Pinned main's [web/src/views/finding.ts](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/web/src/views/finding.ts#L7-L43) keeps drafts in memory, and [src/main.rs](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/src/main.rs#L750-L832) checks the digest and object but not the reported run. A one-hop no-path result does not rule out a multi-hop chain. Keep pixel coordinates, object identity, linked evidence, and original-run proof separate.

### Contract, compatibility and portable distribution

The [src/main.rs](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/src/main.rs#L921-L987) reports structural validity and human-oriented CLI errors; the HTTP paths already use more structured results. Provide an opt-in machine-readable failure mode; do not silently change existing CLI consumers. Preserve `legacyUnverified` as readable, not verified. Resolve sources only under an explicitly selected root and revision, distinguishing unavailable source from stale symbol or a successful lookup. The [docs/requirements-and-decisions.md](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/docs/requirements-and-decisions.md#L30-L45) still has an outdated digest status. Update documentation without rewriting historical receipts.

The [.github/workflows/ci.yml](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/.github/workflows/ci.yml) verifies a checkout on Ubuntu. The [src/main.rs](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/src/main.rs#L913-L918) and [src/main.rs](https://github.com/annrey/Preview-Traceability/blob/e305826e9a6498995f54ae8f9944e589d9c74638/src/main.rs#L1011-L1037) tie assets to the build-time source root. Run the packaged artifact with no access to that checkout, then verify the static assets, loopback bind, read-only mapping and local archive survived restart. A green build does not qualify installation or upgrade.

## Sign-off sequence

1. Close R1 and R2 at the same merged revision; add the negative cases above.
2. Run the browser-to-Rust bridge with a release candidate and explicit original-byte readback.
3. Run a fresh-user pilot on a status or flow result, without a hand-authored bundle. Ask the reviewer to describe what the evidence establishes before showing internal IDs. Execute one real local agent handoff within consented scope.
4. Qualify portability, install and upgrade on the promised distribution platform. Keep the historical comparison and read-only mode available even when a source or run receipt is absent.

Do not mark a dependent conclusion verified past its earliest untested or failed premise. Continue independent checks and attach their exact revision and scope. No implementation was changed by this review.

Related: [RPD](../rpd.md#v10-release-criteria) · [stepwise workflow](../stepwise-review.md) · [task-contract audit](../task-contract-audit.md) · [previous review board](2026-11-25-stepwise-review.drawio).
