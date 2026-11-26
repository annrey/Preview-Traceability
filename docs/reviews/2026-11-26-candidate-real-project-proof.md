# Candidate-ranker dogfooding proof and Craft Anything comparison

Status: **directional evidence, not release-gate completion**. The exercise used a real UI regression in this repository's own web application, but it was a dogfooding proxy rather than an independent external-project proof. The reviewer was an isolated AI testing agent, not a human first-time user. Original capture artifacts remain local and are not committed.

## 1. Real-project proof setup

Target: Preview-Traceability itself at pre-fix revision `e8f5310f5bd3294253f9e1d52bab6c1ebb384253`, before the receipt selector fix in `1a3f17f`. The ranking/confirmation CLI was the local `preview-provenance` binary built from candidate-ranker revision `653766e429c81afa825ffee0623a509697f2796f`.

Observed symptom: in the finding editor's **Original runtime reference** selector, run A was selected and frozen, the assembly was reset, and run B was created. After selecting current run B, the control still offered superseded run A even though the explanatory copy said the draft referenced run B.

Local-only inputs were constructed from the running pre-fix application:

- a capture bundle containing the real screenshot and one hotspot for the visible selector;
- a scan bundle for the matching `web/src` tree;
- a candidate model cache already populated at pinned model revision `751bff37182d3f1213fa05d7196b954e230abad9`.

No target source was modified. The scan and candidate generation did not execute target code.

## 2. Measured result

| Measurement | Result | Interpretation |
| --- | --- | --- |
| Fresh-reviewer proxy elapsed time | **3m20s** (`2026-11-26T10:45:52Z` start → `2026-11-26T10:49:12Z` stop) | Start was before reading the case inputs; stop was after the confirmed bundle and anchored finding existed. Directional only; an isolated AI testing agent is not a human fresh reviewer. |
| Correct implementation module | `module:views/finding.ts` | Confirmed after source inspection. |
| Correct candidate rank | **4th of 10**, score **0.177979** | Outside the synthetic top-3 hit-rate result and below the candidate threshold. |
| Top candidate | `module:views/assembly.ts`, score **0.354114** | Semantic false positive: lifecycle/run-reset vocabulary matched, but the file did not own the visible control. |
| Files inspected by reviewer | 4 modules in depth plus targeted grep of `shell.ts` | Human-style source inspection remained necessary. |
| Confirmed edges | Exactly one: `target:original-runtime-reference` → `module:views/finding.ts` (`calls`) | The reviewer did not bulk-confirm candidates. |
| Confirmed bundle SHA-256 | `a172b66988886bbf54ed4d3dac8646c231c47ef64cb7467fe95f39397267ae8c` | Digest of the local-only confirmed artifact bundle. |
| Finding JSON SHA-256 | `797582bf6988b6d21d71ebc8208d722a5fac0adebb21d84530f72ce4f610c374` | Digest of the local-only anchored finding. |
| Validation | `validate` passed; `review` exited 0 with `bundleVerification: verified` | The digest-bound bundle and anchored finding round-tripped through the CLI. |

The reviewer rejected `views/assembly.ts` because it starts/resets runs and invokes the finding view but does not construct or mutate the selector. It rejected `assembly.ts` as receipt data-model code and `finding.ts` as serialization/validation code before confirming `views/finding.ts`, which constructs the visible `<select name="run">`, owns its change handler, and rewrites the explanatory copy.

`review` reported `linkStatus: noDirectLinks` because that field tracks direct links to evidence/action/session/agent record nodes through the documented record relations. A symptom-to-source-module `calls` edge is visible in `outgoingEdges` but is not a record link. This is not, by itself, proof of a consumer bug; it does show that the CLI summary does not yet give a purpose-built answer for “which source module was confirmed?”

## 3. What this proves and does not prove

This exercise supports three narrow claims:

1. A real captured UI regression can be carried through scan → local candidate generation → reviewer inspection → explicit confirmation → digest-bound finding validation.
2. The local model can produce a useful candidate list even when the correct answer is not the top hit; reviewing four candidates in 3m20s is within the ten-minute V1 budget for this one case.
3. The trust boundary held mechanically: generated candidates stayed `inferred`, only the deliberately reviewed edge became `confirmed`, and the model did not confirm anything by score.

It does **not** close V1 or V4:

- V1 still needs an unfamiliar human reviewer, with assistance/corrections recorded and ideally a no-ranker comparison arm.
- V4 still needs a consented external or independent project, a real agent export, and a second reviewer reopening the evidence unassisted.
- One object in one dogfooding project cannot estimate real-world precision. The correct result ranked fourth here, unlike the synthetic fixture's top-three hit rate.

## 4. Craft Anything comparison

Craft Anything was inspected read-only at `e68363d0f4182a2e083b459c96f652ef8cca38b7`. No code, assets, or wording were copied. The reusable ideas are architectural, not implementation reuse.

| Craft Anything idea | What Preview-Traceability can borrow | Priority |
| --- | --- | --- |
| Evidence records distinguish confidence (`observed`, `derived`, `inferred`) and authority (`original files`, `our run`, `earlier record`, `outside service`, `reasoning`). | Add explicit authority/confidence vocabulary around candidates, reviewer confirmation, bundle digests, source inspection, and runtime observations. A cosine score should always read as inferred reasoning, never as evidence of behavior. | High |
| Unknowns and limitations are first-class rather than implicit absences. | Represent unanswered mapping questions, rejected candidates, missing runtime proof, and coverage boundaries structurally. Absence of a candidate must not read as absence of implementation. | High |
| The rebuild loop includes a distinct Check phase after analysis/build. | Add a post-confirmation acceptance check for the intended question: exactly one confirmed symptom-to-source edge, digest-bound finding validates, candidate provenance survives, and unresolved alternatives remain visible. | High |
| Large results are progressively disclosed and paged. | Add a compact candidate summary mode. `map-candidates` currently emits a full merged bundle containing the capture payload, which is poor interactive ergonomics. | High |
| Checks and target kinds are extensible through registries rather than hard-coded one-offs. | Keep scan/candidate extractors behind explicit interfaces so TypeScript module scanning is one adapter, not the product's only model. | Medium |
| UI, CLI, MCP, and automation share one behavior surface. | Extend the existing CLI/HTTP parity principle to browser confirmation and review-ledger edits, so every visible action has an equivalent automation path and response shape. | Medium |
| Permission posture is explicit. | Keep the non-invasive mapping boundary as a named mode with explicit allowed/forbidden operations; any future deep/runtime mode should be opt-in and visibly labeled. | Medium |
| Project state is artifact-oriented and resumable. | Persist reviewer decisions, open questions, rejections, and uncertainty in a review ledger rather than only in chat/prose. | High |

## 5. Recommended next slices

1. **Compact candidate summary.** Add a summary output that lists rank, module, score, matched fields, threshold state, and artifact pointers without embedding the capture payload; keep full bundle output as a separate artifact.
2. **Structured review ledger.** Record accepted and rejected candidates with reviewer note, timestamp, inspected evidence references, and unresolved questions. The rejection trail in this exercise was valuable evidence but existed only as report prose.
3. **Purpose-built acceptance check.** Validate the real proof contract directly: exactly one confirmed symptom-to-source edge, digest match, finding validity, provenance retained, and no accidental bulk confirmation. Do not use `linkStatus` as a proxy because it answers a record-link question, not a source-ownership question.
4. **Evidence typing.** Extend candidate/confirmation metadata with explicit confidence and authority labels. For example: candidate = `inferred` confidence plus `reasoning` authority; reviewer source inspection = `observed` confidence plus `original-files` authority; runtime behavior = `observed` plus `our-run` authority.
5. **Structural ranking signals.** Reduce semantic false positives by extracting ownership clues: visible DOM strings, selector construction, event-handler ownership, serialization ownership, and import/call direction. Keep these as ranking features only, never automatic confirmation.
6. **Benchmark protocol.** Repeat this exercise with independent human reviewers and separate ranker/no-ranker arms. Measure elapsed time, correct rank, wrong files opened, assistance, corrections, and whether final validation answers the intended question.

## 6. Craft ideas not to copy wholesale

Preview-Traceability does not need Craft Anything's full reverse-engineering or rebuild engine for the current milestone. The useful transfer is the evidence contract, first-class unknowns, measured check loop, progressive disclosure, explicit permissions, and extensible registries. Borrowing those ideas should strengthen the existing narrow product boundary rather than expand it into a general software-reconstruction platform.
