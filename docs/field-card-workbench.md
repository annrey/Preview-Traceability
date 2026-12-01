# Field-card workbench

**Status:** Design and documentation plan. This is a proposed slice. It does not implement a prototype, add a fixture, or move any acceptance gate. v1.0 remains on hold.

The [RPD](rpd.md#object-centered-qa) already states the intended field-card behavior, and the [canvas roadmap](canvas-workbench.md#object-centered-qa-roadmap) already sequences it inside the existing V1–V5 gates. This document plans the first slice and the later documentation updates. Where a locator or a second view is not in the current bundle, it stays a proposal.

## Outcome

The workbench opens on the thing being built. Design looks at play, engineering looks at rules and code, QA looks at reproduction and acceptance, and an agent can read the same object a person points at. Preview-Traceability is worth building so these views can jump to each other.

One field card is the shared entry. A person and Codex answer three questions from it: what was pointed at, what changed, and how we know it is fixed. Those answers stay independent, in the same way the RPD keeps bundle integrity, mapping confirmation, and retest outcome independent.

The first prototype, when a later change builds it, runs two synthetic cases through that one card. This plan is the contract for that prototype. It is not the prototype.

## Non-goals

- Drawing the whole project as nodes, or moving the project into 3D.
- Opening on a task list, a 3D overview, or a new issue tracker.
- Editing source, executing a flow, or running the target from the canvas.
- Lighting an execution path when no run record was imported.
- Treating a guess about a skeleton, a collision body, or a call stack as evidence.
- Collapsing an original run, a later retest, and a simulation into one "verified".
- Claiming v1.0, a real-project proof, or a mapping of any private product.

2D is the default for reading and lookup. 3D is for a later slice, and only where space itself changes the judgment: occlusion, placement, collision, or camera. The existing 3D logic schematic in [the 3D standard](3d-logic-graph-standard.md) remains a neighborhood drawing of mapped nodes. It is not a spatial scene, and this plan does not change that standard.

## Terms this plan keeps

| This plan | Existing term | Boundary |
| --- | --- | --- |
| Revision | Snapshot ID, bound by the bundle digest on the finding anchor | A different byte stream is a different bundle, even with the same IDs. |
| Stable object ID | Node ID in that snapshot | Labels, coordinates, and screenshots do not identify the object. |
| Screenshot locator | Frame region on a capture, as in the [mapping contract](mapping-contract.md) | It helps a person find a place. It is not cross-version identity. |
| Inferred link | `inferred`, or `confirmation.state` of `unresolved` or `stale` | A candidate is not a confirmed binding. |
| Confirmed link | Explicit `confirmation.state: "confirmed"` | Confirmation is not an executed call and not a retest. |
| Finding | The handoff that carries the anchor, the observation, and any supplied references | Persistence of the finding is not verification of its claims. |
| Original run | The run the first observation was tied to, when a receipt exists | The built-in assembly receipt is one synthetic loop already implemented for that fixture. It is not a test-trace import and not a game run. |
| Later retest | `laterReproduction` when a second, distinct run is supplied | A retest does not replace the original observation. |
| Simulation | An isolated workbench-owned exercise | A simulation never implies that the original behavior ran. |

A location with no stable object may record a visible observation. It must not silently attach to source. A missing or ambiguous candidate leaves the original intact and waits for an explicit choice.

## References

These are design references, read from public documentation. They are not dependencies, and no upstream text or code is copied. The four references stay in the order they were chosen. The later build order is different and is stated after the table.

| Reference | Borrow | Refuse |
| --- | --- | --- |
| [buildingSMART BCF](https://technical.buildingsmart.org/standards/bcf/) | A field bookmark. Someone hands off more than a sentence: the revision, the object's stable id, the viewpoint, the components they selected, and a picture of that view. Another person opens the same revision, the same object, and the same viewpoint. Coordinates help a person find a place. In a game, the bookmark can also name an action segment or an event time. | A BIM file format, an IFC model, a BCF server, or round-tripping edits back into the target. |
| [Blueprint debugger](https://dev.epicgames.com/documentation/unreal-engine/blueprint-debugger-in-unreal-engine) and [StateTree debugger](https://dev.epicgames.com/documentation/unreal-engine/statetree-debugger-quick-start-guide) | How to see a rule happening. The graph can show the path the design allows. A recorded run can show the path that run took, including the nodes or states that were active and the values captured for that run. The two presentations stay separate. | Breakpoints, stepping, watches, forcing a condition, or disabling a state. Those controls change or pause a live target. With no imported run record, draw only the static relation and leave the execution line unlit. A pin with no execution has no runtime value. |
| [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer) and [Storybook interaction testing](https://storybook.js.org/docs/writing-tests/interaction-testing) | QA timeline and a repeatable case. Trace Viewer replays the actions and page snapshots of one test, so a failed step can be opened again. A Storybook story makes one component state, and its interaction, a named case. The first slice reads a user-selected test artifact, lets QA jump from the failed step back to the preview, then compare a new version. | Recording the target, uploading a trace, running a `play` script, or treating a story assertion as our verdict. Label the original run, a later retest, and a simulation separately. |
| [Penpot Inspect](https://help.penpot.app/user-guide/dev-tools/) and [n8n executions](https://docs.n8n.io/workflows/executions/all-executions/) | Penpot's progressive disclosure: properties appear after an object is selected, and stay quiet before that. n8n keeps execution history apart from saved workflow versions, and opening a past execution locates the steps of a run that already happened on the same flowchart. A retry is a new execution. | Editing source on the canvas, copying a run back into an editor, pinning data, retrying a flow, or executing a flow. Inspect does not become a code-export panel. |

The n8n page above is the executions list the reference named. Current n8n docs also describe opening a past execution and inspecting one node's data from that run. That is the step-location idea. This plan does not adopt n8n's retry or copy-to-editor actions.

Build and documentation order, which is not the same as the reference list:

1. BCF field handoff.
2. Playwright retest record, including the Storybook idea of a named repeatable case.
3. Blueprint and StateTree runtime overlay, only over an imported run.
4. An AppFlowy-style board last, as another view of the same field cards. It does not create a second issue identity.

Penpot's disclosure and n8n's refusal to run or edit apply to the first slice. They are restraints, not a later product.

## Field-card contract

A field card is a reading of one finding anchor. It adds no identity besides the snapshot and the stable object ID.

| Part | Required | What it is | What a reader may do with it |
| --- | --- | --- | --- |
| Revision | Yes | Snapshot ID plus the bundle digest on the anchor | Open that revision. A digest mismatch stops the reading. |
| Stable object ID | Yes, when the handoff names an object | Node ID in that snapshot | Select that object in preview, logic, text, and CLI. |
| Viewpoint | When the handoff includes one | Camera, or the frame placement that recovers the same view | Move the person to the same place in that revision. |
| Action time | No | Clip or action segment plus a time, or an imported event ID | Locate the moment. It does not name a second object. |
| Screenshot locator | No | A rectangle on a captured frame | Help a person find a place. It does not survive as identity into another revision. |
| Observation | Yes for a finding | The reviewer's words about what they saw | Record the report. Words are not a run receipt. |
| Selected set | When more than one object was included | Each member has its own stable ID | Keep the set explicit. Do not collapse it to the nearest label. |

The screenshot locator and the stable ID answer different questions. The rectangle says where the pointer landed in one picture. The ID says which mapped object that choice resolved to. Identical visible labels stay distinct by ID and by review context, and the original pixels stay unchanged. If the hit matches more than one object, the card is not created until the person chooses.

Viewpoint and action time are proposed locator fields. The current finding anchor stores snapshot, object, optional run and candidate IDs, and the bundle digest. Adding camera, clip, time, or an event ID is a later schema slice. Until that slice exists, a prose note in the finding is only text. It must not be parsed into a source binding.

Static mappings draw by default. An observed step is highlighted only when the evidence is tied to one specific run. The original observation, a later retest, and an isolated simulation each keep their own provenance.

"How we know it is fixed" is three separate readings:

| Reading | Question it answers | A passing look that is still the wrong conclusion |
| --- | --- | --- |
| Bundle integrity | Which bytes and which revision | "The digest matched, so the bug is gone." |
| Mapping confirmation | Which links a reviewer confirmed | "A route is drawn, so that route ran." |
| Retest outcome | What a later, labeled run recorded | "A simulation showed the new pose, so the original report is verified." |

If any of the three is absent, the card says so. Absence is not a pass.

## Two synthetic cases

Both cases are specified here so a later prototype can build them from synthetic material. This change adds no fixture, no screenshot, and no path into another repository. Private source, captures, and agent sessions stay out of Git.

The same card shell answers both. The summary stays on the card. Source, candidates, and run detail open on demand, after the object is selected.

### 关联所选消息

English gloss: associate the selected message.

The card opens on a synthetic sidebar, at the revision where a selected message was reported. The selected message is the stable object. From that object the card can reach four supplied things, and only those that were actually supplied:

| Thing the scenario asks for | What the card may show | Gap when it was not supplied |
| --- | --- | --- |
| The old sidebar | The capture or preview of that sidebar, with the selected message anchored | Do not substitute a newer screen. |
| The route | A confirmed link from that message to a route in the same snapshot | An inferred route stays a candidate. No link means no route, not a search through names. |
| The Rust store | A confirmed source anchor whose role in the synthetic map is the store | A module path is a locator. It is not proof the store ran. |
| The fix revision | The explicitly paired later snapshot of the same object | A missing counterpart keeps the original selection. Do not pair by label. |
| The retest | A later reproduction with its own run identity | `notSupplied` stays visible. Do not borrow the original observation or a simulation. |

The sidebar, route, and store are a static relation unless a supplied run records that this run took that path. With no run record, the lines stay unlit. A person can still read the confirmed structure.

A negative case: the card shows a route name, a store path, and the word "fixed" because a candidate ranker suggested them and a simulation clicked the message. That display looks complete and is a failure. The route and store are still candidates, the simulation is not the retest, and nothing has confirmed a fix.

### 角色落地时脚底悬空

English gloss: feet hover above the ground on landing.

The card opens on a synthetic character at a landing moment. It shows the character, the action, the time, and the camera. Those four are locators for the observation. The character is the stable object when an ID was supplied. The action and time locate the segment. The camera is the viewpoint.

Without a run record, the card may say the hover was seen. That sentence is the observation. It must not name a skeleton, a collision body, or any other cause. A guessed cause is not evidence, even if the picture makes the guess feel obvious.

The landing is a case where placement, collision, or camera can change the judgment, so a later spatial view could be justified. The first slice still answers in 2D. It stores the camera, actor, and time so that a later view could open the same place. It does not open 3D, and it does not invent a rig.

A negative case: the card shows the character off the ground and highlights a collision node, with no imported run and no confirmed collision link. The picture is real as an observation. The highlighted cause is a failure.

### Shared exit for both cards

From either card, a person and Codex can answer:

1. **What was pointed at.** Revision, stable object ID, and any viewpoint or action time that was stored as a locator.
2. **What changed.** The paired later snapshot, or an explicit statement that no counterpart was supplied. Confirmed link changes stay distinct from candidates.
3. **How we know it is fixed.** The retest's own record, or an explicit gap. A digest match, a confirmed link, and a simulation do not fill that gap.

The CLI reading of the same anchor uses the existing `review` result. A failed anchor and a valid anchor with no direct evidence remain different outcomes. An agent reports what the evidence supports and does not promote a candidate, a screenshot, or a guess into a cause.

## View-jump map

The views are readings of one anchor. Jumping changes the presentation. It does not create a new object or a new verdict.

| Reader | Starts from | Can jump to | Stays true across the jump |
| --- | --- | --- | --- |
| Design | Play: the sidebar, the character, the pose, the camera | The rule the design allows, still unlit unless a run was imported | The visible object and the revision |
| Engineering | Rules and code for that object | The preview at the same viewpoint or action time | A source location is not an executed call. An inferred edge stays inferred. |
| QA | Reproduction and acceptance | On the first card: the original observation, the paired new version, and the retest, each under its own label. After a user-selected trace exists: the failed step, then back to that same preview | Original run, later retest, and simulation keep their labels |
| Agent | The same entry the person used | `review` of that anchor, then the same three answers | No causation from a direct link. No "verified" that merges the three readings. |

Closing the inspector does not clear the selection. A frame-only note, with no stable object, stays labeled as unmapped. Use remains unavailable for an imported artifact. The card does not execute the sidebar, the route, or the landing.

## Documentation plan

Update the documents below only when the corresponding slice exists. Each update points at evidence for that slice. None of them may say that writing this plan delivered the slice, and none of them may move v1.0 off hold.

| Order | Slice | Documents to update then | The update must not claim |
| --- | --- | --- | --- |
| 1 | BCF field handoff | [mapping-contract.md](mapping-contract.md), for viewpoint and action time as locators beside the screenshot rectangle; [review-workflow.md](review-workflow.md), for the finding as the field bookmark a second person reopens | BCF compatibility, a BIM server, or that a coordinate is object identity. Do not present the two cases as fixtures until synthetic bundles exist. |
| 2 | Playwright retest record | [original-run-receipt-design.md](original-run-receipt-design.md) and [review-workflow.md](review-workflow.md), when a user-selected test artifact can be opened and a failed step returns to the preview | That this product records traces, runs Storybook, or that a trace proves a mapping. Do not fold the original run, the retest, and a simulation into one status. The assembly receipt stays the built-in simulation it already is. |
| 3 | Blueprint runtime overlay | [canvas-workbench.md](canvas-workbench.md), and [3d-logic-graph-standard.md](3d-logic-graph-standard.md) only if a spatial or overlay drawing is actually added | A live debugger, breakpoints, or an execution line inferred from a static link. Do not describe the current 3D logic schematic as a camera view of a character. |
| 4 | AppFlowy-style board | The queue section of [canvas-workbench.md](canvas-workbench.md), last | A new issue identity, cross-device sync, or workflow administration. The board is another arrangement of the same cards. |

[design-references.md](design-references.md) may later gain a short row for these references. That row must not copy upstream text or list the tools as dependencies.

The RPD's object-centered section already says the intended behavior. A later RPD edit may link a receipt for a built slice. It must not mark A1–A5 or V1–V5 met because this plan, or a synthetic card, exists. Human fresh-reviewer timing and independent real-project proof stay on their own gates.

## Outside the first slice

The first prototype, when a later change builds it, is one 2D field card and the two synthetic cases. This document does not build it. On that card, a retest is a labeled record that was already supplied, or an explicit gap. The card does not replay a trace to produce that label.

The following stay outside that prototype:

- A 3D overview, a character rig, a collision volume, or a saved-camera scene.
- A Blueprint or StateTree execution overlay.
- Reading a user-selected trace and jumping from its failed step. That is the Playwright slice, after the card exists.
- An AppFlowy-style board.
- Source editing, flow execution, hooks, and background collection.
- Pairing revisions by label, confirming a link by suggestion, or filling a missing retest with a simulation.
- Any use of a private project, including its screenshots, store, or agent sessions, as repository material.

A future implementation can use the negative cases in the two scenarios as the checks where a wrong outcome looks like success. Until those checks have been run on a pinned revision, the field card is planned, not shipped.
