# Task contract and evidence handoff audit

**Date:** 2026-11-25  
**Audited revision:** [`944178f`](https://github.com/annrey/Preview-Traceability/tree/944178f61fbb3c587fa61f4092e69aee1cf03147)  
**Scope:** Read-only review of the Rust CLI and adapters, TypeScript review surfaces, reviewer Skill and role, and relevant docs and tests. This is a point-in-time audit, not a claim about later commits or a security assessment.

## Summary

The core already separates verified bundle identity from the presence of direct evidence, and its one-hop query distinguishes declared links, candidate links and no direct link. The next improvement is to preserve those distinctions when rendering comparisons or handing findings to another reviewer.

**Fix first:** the Before | After check strip gives the same row to a check linked through a confirmed edge and one linked only through an unresolved edge. Then make findings reopenable against immutable original bytes, and give suggested mappings and CLI failures explicit outcomes. These are small changes to the existing review loop, not reasons to build a new agent orchestration layer.

## What to keep

- **Separate outcomes.** Rust reports bundle verification and direct-link status independently. A wrong digest stops resolution; an absent digest stays readable as `legacyUnverified`. Even a matching digest and direct records do not verify execution, source authenticity or causation. [src/main.rs:155–195](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/main.rs#L155-L195) · [src/main.rs:793–907](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/main.rs#L793-L907)
- **Bounded queries.** The shared path query reports `found`, `inferred_only` or `no_path` for one-hop `calls`, without claiming that a multi-hop path or an execution trace was examined. CLI and HTTP success outputs have parity coverage. [src/path_query.rs:42–104](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/path_query.rs#L42-L104) · [tests/cli-http-parity.mjs:78–94](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/tests/cli-http-parity.mjs#L78-L94)
- **Precise handoff language.** The browser says “Download requested,” not “Saved.” The Skill states that `inspect` supplies no verification result, source locators are not evidence, and a candidate link is not confirmed. [web/src/views/finding.ts:87–109](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/web/src/views/finding.ts#L87-L109) · [skills/preview-traceability/SKILL.md:8–13](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/skills/preview-traceability/SKILL.md#L8-L13)

## Findings

### P1 · Comparison rows lose the evidence-link state

**Observed:** `evidenceCheckRows` collects adjacent evidence IDs and creates rows without edge state, type or direction. With the audited TypeScript functions, a check linked via `unresolved` and the same check linked via `confirmed` produced identical rows. The ordinary evidence traversal excluded the unresolved link. Rust `review` separately restricts direct supporting records by relationship, direction and confirmation. The comparison's “not a verdict” disclaimer addresses the check's outcome but does not identify a candidate association. This was a function-level check, not a browser replay. [web/src/compare.ts:92–113](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/web/src/compare.ts#L92-L113) · [web/src/views/compare-panel.ts:56–66](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/web/src/views/compare-panel.ts#L56-L66) · [src/main.rs:843–890](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/main.rs#L843-L890)

**Change and acceptance:** Preserve relation type, direction, confirmation and the revision each check covers. Distinguish confirmed support, candidate association and other adjacent context; do not claim that any of them proves the fix. Test confirmed support, unresolved support, a different relation or direction, and a check that applies only to the older revision. Candidate or unrelated records must not close the current evidence gap. Use a shared Rust/TypeScript fixture for the classification, without requiring both interfaces to display identical amounts of context.

### P1 · A suggested import mapping has no readable basis

**Status:** addressed in the current implementation. Import records keep the compatible `objectId` and add optional mapping basis, all matched candidates, conflicts, target membership status (`present`/`missing`/`unverified`) plus the exact target bundle digest and snapshot, and `confirmation: "unconfirmed"`; optional `--bundle`/`--snapshot` validation reports absent objects without promoting them.

**Observed in source:** The adapter picks the first matching sidecar entry by specificity, including record ID and fallbacks such as line number or session ID. It returns an `objectId` or records the item as unmapped, but does not report which key won or whether another candidate disagreed. The import command does not receive a target bundle, so it cannot verify membership in the intended snapshot. [src/adapters.rs:1451–1494](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/adapters.rs#L1451-L1494) · [src/adapters.rs:1581–1635](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/adapters.rs#L1581-L1635)

**Change and acceptance:** Keep import compatible. In the authoring layer, expose the candidate targets, matching basis, target bundle/snapshot and confirmation state. Test a precise record match and a broader fallback pointing to different targets, plus an object ID absent from the chosen snapshot. Do not turn any fallback into a confirmed link silently.

### P1 · Byte integrity exists, but the handoff is not yet durable

**Observed in source:** Finding drafts use a browser-side `WeakMap`; the comparison selects two snapshots in the same loaded bundle. The Rust review validates run/candidate fields and the original bundle anchor, but it does not verify an original run receipt. [web/src/views/finding.ts:7–43](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/web/src/views/finding.ts#L7-L43) · [web/src/views/compare-panel.ts:73–94](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/web/src/views/compare-panel.ts#L73-L94) · [src/main.rs:762–832](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/main.rs#L762-L832)

**Change and acceptance:** Archive the exact original bundle bytes in a workbench-owned local store. Keep stable finding IDs and optional run receipts separate. A save whose acknowledgement was lost should be checked by finding ID before retrying. Reopen after restart; verify the original object in the original bundle. Test a different bundle, a digest-less finding, an unavailable receipt, and a new reproduction as different outcomes. Cross-bundle comparison should reference both immutable bundles rather than append to the original. Only explicit pairing or validated lineage can establish correspondence.

### P2 · Machine clients cannot depend on consistent failure shapes

**Status:** addressed for CLI output shape. Batch commands now emit the versioned envelope by default, with structured error codes and a legacy migration escape; HTTP parity unwraps `result` and envelope tests cover invalid input, digest mismatch, missing anchor and I/O failure. The decision history also still lists exact-bundle binding as absent, contrary to the implemented contract. [src/main.rs:190–209](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/main.rs#L190-L209) · [src/main.rs:921–985](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/src/main.rs#L921-L985) · [tests/cli-http-parity.mjs:72–76](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/tests/cli-http-parity.mjs#L72-L76) · [docs/requirements-and-decisions.md:30–45](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/docs/requirements-and-decisions.md#L30-L45)

**Remaining acceptance:** keep the envelope contract versioned and covered as commands evolve. A readable legacy finding is a result, not an error. Keep structural validation separate from opt-in source resolution and update the decision history with the actual status. Do not block offline access merely because source cannot be checked.

### P2 · A stale error can get past a latest-request guard

**Status:** addressed in the current implementation. The path-query helper gates failures with the same request identity as successes; superseded or invalidated failures become abort-shaped rejections retaining the original error as `cause`, while current failures pass through unchanged. Browser reproduction remains outside this unit-level regression evidence.

**Observed:** An isolated async check confirmed that the path helper applies the newest success, but an obsolete non-`AbortError` rejection can still reach the caller. The view filters aborted errors and disconnected panels, not the request identity. That suggests a stale error can overwrite current status; browser reproduction was not performed. [web/src/path-query.ts:19–38](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/web/src/path-query.ts#L19-L38) · [web/src/views/paths.ts:58–69](https://github.com/annrey/Preview-Traceability/blob/944178f61fbb3c587fa61f4092e69aee1cf03147/web/src/views/paths.ts#L58-L69)

**Change and acceptance:** Gate success and failure on the same request identity. Test old failure after new success, old failure after switching snapshots, and a real current failure. Only the current failure should update the status and offer a retry.

## Minimum Reviewer contract

- **Inputs:** user-selected bundle, finding or explicit object; selected source or run receipt only when supplied and in scope.
- **Allowed work:** inspect, verify and summarize. An agent may propose a mapping or follow-up; it does not edit the target, collect unrelated sessions or promote its own proposal.
- **Independent outcomes:** report bundle match, object resolution, direct evidence and original-run status separately. `unknown` or “receipt not supplied” is a valid outcome. No direct edge means no edge found in the searched scope.
- **Retry rule:** a mismatch stops that anchor until the original is supplied. Transient read errors can be retried. After an uncertain write, look up the existing ID first.
- **Handoff:** include the exact anchor, checks performed, evidence references and scope, outstanding unknowns, and one useful next action.

## First delivery slice

Fix comparison evidence semantics, then add local readback and typed failures, then let the authoring flow surface mapping candidates. Use a **status row or flow result**, not only a button, for the end-to-end fixture. Example: a progress view reports completion while the downstream submission is not confirmed. Distinguish the visible state, the rule that renders it and the receipt for a particular execution. If the receipt is absent, a later reviewer should recover the same observation and see the same limit.

## Verification record

Eleven existing TypeScript tests for comparison and finding behavior passed in an isolated Node run on files from the pinned revision. Two additional synthetic checks confirmed identical comparison rows for resolved and unresolved links, and propagation of an obsolete rejection to the caller. The audit did not rerun the Rust suite, CI, Chrome or the private Windows workspace. No fixtures or evidence from that workspace are included.

Related: [RPD review](rpd-review.md) · [Windows field report](windows-workspace-field-report.md) · [Review workflow](review-workflow.md).
