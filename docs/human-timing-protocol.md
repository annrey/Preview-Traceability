# Human reviewer timing protocol

Status: protocol draft — not yet executed. This document defines how to measure the remaining open evidence for the candidate-mapping milestone and V1: **unfamiliar human reviewer timing** from selected capture/source input to a confirmed symptom-to-source link and a usable finding. No timing run counts as evidence unless it follows this protocol; ad-hoc demos and author-run walkthroughs are not reviewer evidence.

## 1. Evidence question

Can a reviewer who is unfamiliar with this workbench start from a selected capture and source slice and reach:

1. **primary outcome** — one correct, explicitly confirmed symptom-to-source link, and
2. **secondary outcome** — a usable exported finding anchored to the same object,

within a combined ten minutes measured from first opening the inputs or the documentation, whichever is earlier, without a pre-authored bundle? First-use documentation is part of the product, so reading it is inside the budget, matching the procedure's clock-start rule. And does the local candidate ranker measurably change time, corrections, or wrong confirmations compared with the same task without it?

## 2. Who counts as a reviewer

- **Unfamiliar**: has never used the workbench canvas, CLI, or bundle format before the session, and has not read the implementation of the task target. Reading the README quickstart during the timed session is allowed — first-use documentation is part of the product.
- **Excluded**: the product author(s), anyone who authored the task fixture, and anyone who has seen the task's correct answer. Their runs may be recorded as pilot runs but never as reviewer evidence.
- AI reviewer proxies (like the 3m20s dogfooding run) are directional pilot evidence only, permanently distinct from human timing.

Record per reviewer: prior familiarity with the target project's stack, and nothing else personal.

## 3. Design

Small-N within-subject comparison, counterbalanced:

- Each reviewer completes **two tasks**: Task C (a visible control symptom) and Task N (a non-control symptom — status/banner/row, per the rpd-review guidance). Different objects, same target project and revision.
- **Arms**: one task with the candidate ranker available (`map-candidates` output), one without (scan output only). Task order and arm-to-task pairing are counterbalanced as **independent** dimensions — if only the pairing alternates, Task C keeps the same position for every reviewer and practice effects become inseparable from task difficulty. Assign reviewers in rotation: R1 = C+ranker then N−ranker; R2 = N−ranker then C+ranker; R3 = C−ranker then N+ranker; R4 = N+ranker then C−ranker; repeat. Each task/arm/order combination then appears across a four-reviewer rotation.
- Minimum useful sample: **two reviewers** (four timed tasks). One reviewer is a signal, not a measurement; record it as such.
- The proctor knows the correct answer; the reviewer does not. Full blinding is impossible in this design — the ranker output is visible — so the counterbalancing and the assistance log carry the honesty of the comparison.

## 4. Task packages

Each task package is prepared before the session and frozen at a recorded revision:

- one capture (screenshot + hotspot) of the symptom, real or high-fidelity synthetic;
- the matching source slice as a directory, at a pinned revision;
- a one-sentence symptom statement written as a user would report it, without implementation vocabulary;
- the correct answer sealed with the proctor only: the owning source module/symbol and why.

First execution uses the synthetic captured-orders class of fixture. A later real-project repetition follows the same protocol with consented local material; originals stay local and only sanitized conclusions are committed.

## 5. Procedure

1. Proctor states: the symptom sentence, where the inputs are, and that the goal is a confirmed link plus exported finding. Nothing else.
2. **Clock starts** when the reviewer first opens the inputs or documentation, whichever is earlier.
3. The reviewer may read any documentation and use the workbench commands and views **available in their assigned arm**. Before clock start, the proctor names the arm's tooling boundary: in the `without-ranker` arm, `map-candidates` and any pre-generated candidate output are not part of the task, and the reviewer is told so. Because the README documents `map-candidates`, a reviewer may still discover it: any ranker use in the `without-ranker` arm is recorded as a `crossover` event with what was used and when, and that task is reported but excluded from the arm comparison. The proctor stays silent except for the assistance rules below.
4. **Clock stops** for the primary outcome when a correct symptom-to-source edge is confirmed in the bundle; restarted for the secondary outcome and stopped again when the exported finding validates against the anchor.
5. **Timeout: 15 minutes per outcome.** Each outcome's timeout is recorded on that outcome only, with the furthest state reached, not as a zero — the other outcome keeps its own status.

Assistance rules:

- Proctor answers only operational blockage (command crashes, unreadable output) and counts every intervention as one assistance event with a one-line cause.
- Proctor never hints at the correct file, never interprets candidates, never confirms whether a choice is right.
- If the reviewer asks "is this correct?", the proctor answers only "the check is yours to make" — that exchange is not assistance.

## 6. Measurements

Record per task, in a structured file under `docs/reviews/` named `YYYY-MM-DD-human-timing-<n>.json`:

| Field | Definition |
| --- | --- |
| `arm` | `with-ranker` or `without-ranker` |
| `taskKind` | `control` or `non-control` |
| `reviewerIndex` | ordinal only, never a name |
| `timeToConfirmedLinkSeconds` | primary; null on timeout/failure |
| `timeToUsableFindingSeconds` | secondary; null on timeout/failure |
| `linkOutcome` | `success` / `assisted-success` / `failed` / `timeout` for the confirmed-link outcome, independent of the finding outcome |
| `findingOutcome` | same values plus `not-attempted`, independent of the link outcome — a correct confirmation followed by an export timeout records `success` + `timeout`, never a single ambiguous state; a link timeout or failure means the finding clock never started, which records `not-attempted` rather than a finding timeout the reviewer never had the chance to reach |
| `wrongConfirmations` | count of edges confirmed then rejected or confirmed incorrectly |
| `corrections` | count of reviewer self-corrections (wrong candidate pursued then abandoned) |
| `correctCandidateRank` | rank of the correct candidate in the arm's candidate list, or null without ranker |
| `candidatesInspected` | how many candidates the reviewer examined in source before confirming |
| `assistanceEvents` | list of one-line causes |
| `crossover` | null, or what out-of-arm tooling the reviewer used and when; a non-null crossover excludes the task from arm comparison |
| `notes` | one paragraph maximum; observable behavior only, no speculation |

## 7. Decision rules

- **V1 timing evidence is positive** when at least two reviewers reach **both** outcomes — the confirmed link and the validated finding — within a combined ten minutes measured from clock start, on both arms, with wrong confirmations at zero or near-zero. A task with a non-null `crossover` cannot count toward either arm's V1 evidence — it is reported separately as an unscheduled data point, since it no longer measures the arm it was assigned to. This matches the first-authoring slice in rpd-review: confirmation and marking share one ten-minute window from opening the inputs. The ranker comparison then informs, but does not gate, the ten-minute criterion.
- **Ranker value is positive** when the with-ranker arm shows materially better outcomes than the without-ranker arm, compared in a fixed order: success rate first — a task counts as a success only when **both** `linkOutcome` and `findingOutcome` are `success` or `assisted-success`, since the usable finding is the product outcome — then median time with failed, timed-out, and `not-attempted` tasks counted at the 900-second cap per outcome (never dropped), then corrections. Dropping null times would let a fast-but-unreliable arm beat a slower reliable one, and `not-attempted` is a consequence of the link outcome already failing the task, so every censored task enters as a cap value regardless of which censoring path it took. With the small samples this protocol produces, report every task row alongside any median. If arms are indistinguishable, that is a finding against further ranker investment — simplify instead.
- **Any wrong confirmation that survives to the finding** is a protocol-level failure of the trust boundary, regardless of time. Investigate before further timing runs.
- Failure patterns, not just times, decide the next prototype slice: candidates never inspected → ergonomics/summary problem; correct candidate absent → recall problem; correct candidate present but rejected → explanation/provenance problem.

## 8. Honesty rules

- A pilot run (proctor debugging the package) is recorded as a pilot, never as reviewer data.
- Partial results are committed as-is; a failed or timed-out task is evidence, not waste.
- No committed artifact may contain real-project material beyond sanitized conclusions.
- The timing file states the product revision, task package revision, and model cache revision so a later improvement cannot masquerade as the same measurement.
