# Classified Logic and Development Graph

Preview-Traceability is a workbench for debugging Codex-assisted development. The source of a defect might be the interface, a rule, a service it calls, or an action that changed it. The graph preserves these distinctions. Persistent annotations and real agent ingestion remain out of scope. The operation gap with Penpot is recorded in [penpot-gap.md](penpot-gap.md).

## What the views share

The workbench opens on 3D Space, the way a 3D force graph opens in three dimensions and can be switched to a flat drawing. The **3D** and **2D** controls keep the same snapshot and object id. 2D Logic is the flat reading of that object: three columns, direct links, and the numbered reading. 3D Space is the force-directed layout with the mapped prototype kept as a floating overlay. A click selects that object. Focus moves the view, and Expand is what recenters the neighborhood. The category of a node is separate from the meaning of each edge. For example, a service can be a dependency and also have its own development evidence.

An edge can carry an optional `inferred` flag for relationships asserted by an importer rather than confirmed by a reviewer. Inferred edges render dashed and lower-contrast in every graph view and are labeled `inferred` in the relationship list. The 3D space can also overlay a second snapshot: added, changed, and removed objects are marked (removed objects appear as wireframe ghosts), and a walkthrough flies the camera through each change in order.

| Category | Node kinds | Example |
| --- | --- | --- |
| Surface | Target, component | Auto-assemble and Assembly Panel |
| Logic and data | Decision, service, data | Validation rule, Placement Service, Assembly Layout |
| Development | Evidence, action, session, agent | Revision record, tool action, Codex session, implementation agent |

The target can represent an app screen object, a website element, or an architecture or workflow node. The current demo supplies known mappings; it does not analyze an arbitrary app or discover its dependencies automatically.

## Edge semantics

| Edge | Direction | Meaning |
| --- | --- | --- |
| `dependsOn` | Dependent to prerequisite | The source requires the target. |
| `calls` | Caller to service | The source invokes the target. |
| `readsFrom` | Reader to data | The source reads the target. |
| `documentedBy` | Artifact or rule to action or evidence | The target record explicitly describes the source. |
| `recordedIn` | Action to session | The session contains the action record. |
| `performedBy` | Action to agent | The agent is recorded as the actor. |

The earlier `supportedBy`, `derivedFrom`, and `affects` edges remain supported for existing bundles. A dependency does not confer provenance. For example, an action that changed a service is not direct evidence that it changed every button that invokes it. The viewer must not present those relationships as equivalent.

## Review walkthrough

- Follow the Auto-assemble button to Assembly Panel, then Placement Service, then Assembly Layout. These edges explain how the feature works.
- Select the Placement Service in v2 and follow its development record to the synthetic action, session, and agent. The action is not present in v1.
- Start from the action to see the affected flow node and service; do not automatically mark the title or any dependent component as changed.
- Compare the Logic and Development Evidence filters. Both views should keep the selected object available when it has no relationships of that kind.

The same contract can later attach a review finding to a snapshot and object, with its evidence and reproduction note. Keep evidence local by default and never imply that a link to an agent record validates the record.

## Reference: Understand Anything

[Understand Anything](https://github.com/Egonex-AI/Understand-Anything) is an MIT-licensed reference for exploring repositories through layers, navigating from a group into a focused neighborhood, and overlaying the impact of a diff. Its upstream documentation distinguishes parsed code facts from model-supplied summaries and architectural labels. Preview-Traceability should preserve that distinction for any future imported structure.

Its repository graph could become an optional input for the Logic layer after the format and version are verified. Imported code relationships would remain structure, not proof of a change, a tool action, or an approval. Preview-Traceability starts from an object a reviewer can see, ultimately a marked defect, and links it separately to a source location, an artifact revision, and authorized session or action evidence. No upstream plugin, graph importer, or live agent connection is bundled in this increment.

## Product direction: reveal the logic behind a working prototype

The default entry should be the feature in use, not the graph. In **Use Prototype** mode, a click should do what a user would expect the feature to do. In **Inspect Logic** mode, the reviewer can select the same control, open its local logic and development graph in 2D or 3D, and return to the same prototype state. Do not make every prototype interaction select a graph node.

The built-in Auto-assemble example places one synthetic part and records both rejected and accepted candidates. Inspect Logic can show those observations beside the fixture graph without claiming a historical agent caused them. Keep the graph available, but do not require a reviewer to open it before reproducing a defect. Future annotations can attach to the exact snapshot, object, run, and candidate. Existing-project bundle previews remain read-only.

## Reference: Craft Anything

[Craft Anything](https://github.com/storytold/craft-anything) is available under MIT or Apache-2.0. Its project layout gives the generated app, captured material, verification checks, and open questions separate places. Borrow the separation, not the workflow for reconstructing a target: our focus is a prototype the developer owns, issues discovered while using it, and evidence the developer explicitly attaches.

Keep the runnable preview, review findings, and evidence distinct. For example, a placement problem can retain its reproduction step and snapshot even before a related Codex action is known. Check results should be linked without treating them as approval. No upstream code or inspection tooling is bundled.
