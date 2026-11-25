# Windows workspace field report: reviewing a selected-message handoff

**Trial date:** 2026-11-25 · **Preview-Traceability baseline:** [`77c3c336`](https://github.com/annrey/Preview-Traceability/tree/77c3c336f5e51da9ab06817d45a38530f039656b)  
**Scope:** A Windows field trial of a local authoring workflow. The trial observations below come from the local operator's report. Component names, node IDs, and test examples in this document are sanitized or synthetic. The original workspace export, findings, paths, conversations, and runtime receipts are not included.

## Where the tool earned its place

Preview-Traceability was useful for investigating a specific problem, revisiting a change, and handing the evidence to another developer. The authoring workspace remained the better place to read or compare drafts. The biggest gain came on the second visit: someone who did not build the graph could start with the visible control and recover the basis for the first review.

The trial traced a **Link selected message** control. The reviewer needed to see which message the sidebar submitted, where the route checked the current user and branch, and where the Rust core wrote the link. This let a later reviewer locate the code relevant to a question such as “Where is the candidate's parent checked?” It did not prove that a particular click executed that code. Two findings resolved against the original pre-fix snapshot.

## Where the workflow cost time

| Reviewer task | What happened in the trial | What the product should do |
| --- | --- | --- |
| Understand an unfamiliar button | The reviewer read the sidebar, route, and Rust core, then authored the objects and edges by hand. A one-off question may be faster to answer in source. | Make a small map easy to start from user-selected artifacts. Offer candidate links with their reasons; require review before treating them as confirmed. Measure time from capture to first useful map. |
| Follow the button through to the core | The declared shape was `target:link → service:route → service:ledger`. The two-endpoint query returned `no_path` with `maxHops: 1`. The intermediate edge worked when queried directly. This was consistent with the API contract. | Say “No direct call found (1 hop)” and show direct neighbors. Keep unconfirmed edges distinct. If multi-hop is added later, show each edge and its status, and do not present the result as a runtime trace. |
| Reopen a source reference after a change | A bundle with a deliberately missing source file still passed `validate`. That demonstrates structural validation, not source availability. An obsolete line can also point to plausible but unrelated code. | Prefer structured `codeLinks`. Offer read-only resolution against an explicitly selected local source root and revision. Distinguish resolved, missing, changed, and unchecked. Preserve offline review of historical bundles. |
| Decide whether the fix was verified | `review` verified the original bundle bytes. Removing the digest still yielded exit 0 with `legacyUnverified`; changing even one byte of the original bundle caused a mismatch. Fix evidence lived in a separate report. | Show bundle integrity, link status, and runtime test status separately. Exit 0 is not a verification badge. Keep the original bytes and anchor; attach later evidence without overwriting either. |

## What the trial actually verified

The operator reviewed source, exercised the Rust CLI and local service, and checked the original finding anchors. The operator reported that the launcher rejected an incompatible old instance, started a matching instance, and reused that instance on the next launch. The sidebar error handler passed five injected cases: expired login, insufficient permission, upstream failure, disconnection, and success. A frontend build contained the new messages. Those injected cases were not repeated as logged-in browser interactions. No first-time-user browser walkthrough was completed as part of this trial. The original findings describe the **pre-fix** state; their matching digests do not verify the fixes.

## Recommended next increment: compare the same control across revisions

Start with the existing 2D Inspector. Select a stable control once and show **Before | After**, with one evidence strip underneath. Each side names its snapshot and shows its own source references and meaningful rule changes. A check record names its revision, method, expected result, and observed result. If there is no check, show **Not tested**. If a counterpart is missing or ambiguous, keep the original selection and ask for an explicit match rather than guessing from the label. Leave 3D and multi-hop traversal out of this slice.

Use a **synthetic Start control** to test it. Before, readiness checks only the health response; after, it also checks process and configuration identity. Provide synthetic check records for “reject incompatible instance” and “reuse matching instance” and leave one browser scenario untested. A reviewer who did not build the fixture should be able to answer what changed, which version each check applies to, and what remains untested, without opening a second report.

Acceptance checks for the same slice:

1. Switching revisions preserves the old finding's anchor and exact bundle binding. An original bundle, a byte-edited copy, and a digest-less finding produce visibly different outcomes.
2. Source references show revision-aware status; missing or unmounted source does not prevent opening the historical snapshot.
3. The synthetic two-edge chain is distinguishable from no edge and an unconfirmed edge. A structural declaration does not count as execution evidence.
4. A fresh reviewer completes the walkthrough in a real browser. Record any CLI, simulated, and browser checks separately.

This is a proposed follow-up, not a shipped feature. It needs no target instrumentation or private workspace data in the repository.

See the [review workflow](review-workflow.md), [mapping contract](mapping-contract.md), and [product requirements](rpd.md).
