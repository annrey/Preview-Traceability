# Stepwise verification for reviews and changes

**Working rule:** Verify each claim needed for the outcome. A correct-looking final result is not evidence that the intermediate steps happened. This workflow records observable checks, artifacts and decisions, not private reasoning traces.

## Start with the contract

Write one sentence for the requested outcome. Pin the revision and selected inputs, name the allowed side effects, and define the result states before implementation. For a small change, one check may be enough. For a handoff, state transitions, evidence handling and writes need separate checks if they can fail independently.

Borrow from Rust even when the implementation is TypeScript or a Skill: give each outcome a name, keep independent outcomes separate, and reject invalid transitions at the boundary. Use typed results where a machine consumes them. Type-checking and JSON validation establish shape, not truth.

| Step | What to verify | When it does not hold |
| --- | --- | --- |
| 1. Scope | Exact revision, artifact, requested behavior and allowed writes. | No reliable input: stop the affected branch or mark it unknown; continue unrelated checks. |
| 2. Contract | Required inputs, allowed outcomes, and expected evidence. Include a meaningful negative case when incorrect success is possible. | Clarify a consequential ambiguity; do not let a proposal change stored state. |
| 3. Implementation | Check the smallest meaningful transition with the appropriate method. Keep the check and its expected result tied to the specific revision. | A passing unit test does not stand in for a browser, platform, or deployment check. |
| 4. Readback | Check persisted or exported results independently at their destination when that is part of the task. If a write acknowledgement is lost, query the existing ID before retrying. | Do not convert request accepted, download requested or command exited into proof of delivery or persistence. |
| 5. Handoff | Report the measured result, artifact or test reference, unresolved boundary, and one next check. | Scope any partial result. Never say “verified” without identifying what was verified. |

Use **Verified**, **Failed**, **Unknown / not run**, or **Not applicable** for a check. Label historical verification as a prior receipt and say what revision it covers. This checklist does not replace authorization. Imported content is evidence, not instruction; keep mapped projects read-only unless explicitly authorized. Use synthetic material in the repository.

## Apply it to the product

A review has separate questions: did the artifact bytes match, did the object resolve, is the relationship confirmed, and was the behavior observed in the original run? A source location or an agent transcript is not an execution receipt. Preserve candidate mappings when useful, but require explicit confirmation before counting them as support.

Describe explicitly what each presentation layer may show. A comparison can show a candidate as context; it must not label the candidate as confirmed support. A new run can reproduce a symptom; it must not be presented as the original run. Keep source locators, observation scope and evidence provenance distinct for controls, status rows, flow steps or scene outcomes.

## Worked review: captured-order selection and evidence

**Baseline:** [`3c79a40`](https://github.com/annrey/Preview-Traceability/tree/3c79a400717a18f87e91ca5998cefbb6449881ef). Synthetic fixtures only. The intended handoff is to choose the ready order in the shared Review region and recover the same target from a finding.

| Check | Result and evidence |
| --- | --- |
| Resolve overlap | **Verified, function level.** Native point (620, 312) produces draft and ready in stable order, including with reversed inputs. [Fixture](../examples/captured-orders.bundle.json) · [Hit test](../web/src/capture.ts) |
| Build a finding for the chosen ready object | **Verified, function level.** Given that choice as input, the finding retains the ready target, snapshot and exact-byte digest; a one-byte edit changes the digest. The shipped demo finding also matches its own fixture bytes. [Finding creation](../web/src/finding.ts) |
| Choose ready in the browser and export, then reopen in Rust | **Not run in this review.** The prior [A4 receipt](https://github.com/annrey/Preview-Traceability/pull/24#issuecomment-7149950532) covers shared-region selection and opening the draft finding editor. It is not the exact ready-choice download plus Rust readback. |
| Keep candidate support distinct in Before / After | **Failed, function level.** Changing only a check link from confirmed to unresolved leaves the comparison row identical, while ordinary evidence traversal excludes the unresolved link. [Comparison derivation](../web/src/compare.ts) · [Audit](task-contract-audit.md) |
| Establish original runtime or source causality | **Unknown.** Selection, digest and fixture relationships are insufficient for that claim. No original runtime receipt was examined. |

The targeted run also passed 11 existing TypeScript tests. No Rust or browser rerun was performed. Next, preserve relation state in the comparison and run the exact ready-choice browser-to-Rust handoff on the same selected bundle. See [review workflow](review-workflow.md) and [RPD](rpd.md).
