# Canvas Workbench

Status: canvas workbench slice. A Canvas mode shows the mapped prototype and the selected object's logic side by side on one board, with a bottom toolbar holding Use, Select, Mark, and Hand plus zoom controls. Escape returns to Select. Persisted readback is implemented for byte-bound findings; original-run replay remains out of scope.

The artifact is the main surface. A reviewer can use the prototype, point at a behavior, or open the logic behind it without learning the source tree first. The project map remains a peer entry for reviewers starting from a rule or module.

```text
+-----------------------------------------------------------------------+
| Project / Snapshot        Preview | Logic | Both          Project Map |
|                                                                       |
|   Prototype frame                        Selected object's logic    |
|   [Auto-assemble]                         Assembly Panel              |
|   ① Finding pin on selection              Placement Service          |
|                                                                       |
|                [Use] [Select] [Mark] [Hand]      [−] [100%] [+]       |
+-----------------------------------------------------------------------+
```

The side-by-side arrangement is optional. Open on the artifact at a readable scale, not on a zoomed-out graph. Show the inspector only when the reviewer opens details or selects an object; closing it must not clear the selection or reset the prototype. The 3D view remains useful for crossing layers, not a requirement for selecting or marking an object.

## Tool modes

| Tool | Canvas behavior |
| --- | --- |
| Use | Send input to a supported runnable prototype. Do not create or change a selection or marker as a side effect. |
| Select | Highlight one mapped object, show its stable ID and open its logic on request. Do not activate the underlying control. |
| Mark | Place a visible pin and open a draft with expected and actual behavior. Prefer an object anchor; a frame-only note must be clearly labeled as not mapped to code. |
| Hand | Pan the canvas without activating or marking the artifact. Zoom and fit belong to the canvas, not to the embedded prototype. |

There is one active tool at a time. Escape cancels the current unsaved marking gesture or returns to Select. Keep tool names visible or accessible; do not require shortcuts. An explicitly supplied read-only bundle has no Use mode; its markup does not execute.

## Selection, finding, and evidence

- Preview, 2D logic, 3D space, and Project Map share the selected bundle's snapshot ID and node ID. Selecting a mapped item in one view can highlight it in another. A pin's position is display metadata, not object identity.
- Inspect the selected object's source hint, dependencies, and development evidence separately. **Find dependents** explains structural reach, not what actually changed. Use an error state when an anchor is unresolved, not a generic evidence gap.
- Preserve the original observation when reopening a finding. A fresh run may reproduce it but must not be shown as the original run unless the original receipt can be checked.
- The first canvas adapts the built-in assembly prototype. Do not add an arbitrary embedded app runner, collaboration service, or general-purpose design editor in this increment.

## First acceptance pass

1. In Use mode, start the assembly. Switch to Select and click the same button; no second run occurs.
2. In Mark mode, pin that button and enter a finding. Canvas keeps the prototype and that object's logic side by side; switching Canvas and HTML preview keeps the selection and draft on the same object.
3. Open the placement rule and find its dependents. Select Auto-assemble in the results and return to the prototype without resetting it.
4. Repeat with a read-only imported sample. Selecting and marking still work; imported pages do not execute.
5. Future import check: with the original run unavailable, keep the finding and its reported reference visible while displaying new runs as reproductions.

Reference: [Figma's UI3 design notes](https://www.figma.com/blog/making-the-move-to-ui3-a-guide-to-figmas-next-chapter/) for the bottom toolbar and [Figma's comment workflow](https://help.figma.com/hc/en-us/articles/360041547593-View-and-manage-comments) for opening a result from a canvas pin or an inspector. These are interaction references, not dependencies.

[FigCraft](https://github.com/storytold/figcraft#built-for-agents) is a reference for keeping a shared command model behind the UI and agent-facing interfaces. Keep deterministic reads such as `index`, `impact`, and `review` callable through the shared core. Canvas tools own pointer gestures and drafts. A graph query does not grant permission to control the prototype, edit files, or publish findings.


## Links in both directions

The inspector lists **Incoming links** and **Outgoing links** for the selected object. It shows explicit, direct relationships in the current snapshot and preserves the original direction and type. A local finding pin is an annotation on the object, not an edge or development record.

For example, the placement service has outgoing links to its rule and input data. The assembly panel's recorded call appears as an incoming link. Select the panel to see the same call as outgoing. **Find dependents** remains a different query: it traverses reverse logic links and excludes evidence. The `inspect` command exposes the same recorded edge directions to an agent.

[Obsidian Backlinks](https://obsidian.md/help/plugins/backlinks) distinguishes linked from unlinked mentions; [Outgoing links](https://obsidian.md/help/Plugins/Outgoing%2Blinks) shows references in the other direction. Borrow the pair, but do not infer a link from a name match or treat a backlink as causality.

## Object-centered QA roadmap

Status baseline: main at `f4a4352`; draft [PR #51](https://github.com/annrey/Preview-Traceability/pull/51) at `e55c386`. Main has archived finding readback, snapshot comparison, frozen synthetic run receipts, the structured CLI envelope, and [legacy-to-semver bundle migration](https://github.com/annrey/Preview-Traceability/pull/52). The draft adds portable cards, local queue/inspector routing and a review-only original-context restore. [Exact-head CI](https://github.com/annrey/Preview-Traceability/actions/runs/46351928684) passed; it does not establish the browser path. View geometry restore, cross-device synchronization and real-project reuse are unverified or out of scope for that draft. Main also includes [opt-in revision-aware source resolution](https://github.com/annrey/Preview-Traceability/pull/53). Its CLI results describe syntactic source presence, not runtime behavior or independent confirmation of the caller-provided revision. The shared V3 negative-case matrix still needs verification.

| Order | Deliverable | Stepwise exit evidence |
| --- | --- | --- |
| 1. Contracts and falsifiers (V2/V3) | Keep the read-only product view, immutable original, explicitly paired candidate, and typed evidence states aligned across browser and CLI. | Validate a legacy bundle and its migrated copy. Reopen the old finding against original bytes; substituting migrated bytes in CLI `review` returns `bundle_digest_mismatch`; the browser also rejects the substitution and leaves the stored evidence unchanged. With no counterpart or multiple matches, retain the original and require a choice. Reopen an unresolved edge as unconfirmed. Candidate proof must not count absent or explicit-null candidate metadata as evidence. |
| 2. Paired field-card walkthrough (V2) | Run the same 2D workflow for the web handoff and game landing fixtures. Keep the evidence summary on the card; put source and run details in the inspector. | In a real browser, open the card from both the queue and canvas; verify exact revision and object, compare the explicit candidate, read the scoped receipt, reopen after restart, and return to the prior workspace. Exercise narrow width and keyboard use. A missing receipt shows the gap, never a pass. For the game, actor/clip/time may locate an observation; 3D or saved camera restore may follow only if needed to judge it. |
| 3. Fresh reviewer and independent handoff (V1/V4) | Measure first use separately from the ranker comparison. Use a consented, local external workflow with a real agent export for independent proof. | For V1, start with raw capture and source and include bundle preparation and documentation in the ten-minute budget. For ranker comparison, start both arms from equivalent capture-and-hotspot bundles, treat two participants as a pilot and finish the four-way counterbalance before drawing comparative conclusions. For V4, a second reviewer opens the exact evidence without the first reviewer coaching. Publish only sanitized results. |
| 4. Portable candidate (V5 and final V2) | Repeat the handoff outside the source checkout on the promised release platform. | Record the exact build, start successfully, locate assets, retain findings after restart and upgrade, and demonstrate rollback without losing local records. Show what is browser-local and what travels in an explicitly exported file. Do not count a successful build or earlier synthetic receipt as release sign-off. |
| 5. After the core loop | Add selective import of user-supplied test traces, then observed-path overlays, then richer queue views. | Start with one format and one failed step. A selected event must resolve to the supplied run, recorded snapshot and object, or show why it cannot. Never infer a highlighted execution path from a static link. Add 3D only when useful for spatial judgment; defer synchronization and broad workflow administration until there is evidence people need them. |

[BCF](https://technical.buildingsmart.org/standards/bcf/) informs stable-object and viewpoint handoff; [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer) informs the trace step and snapshot experience; [Blueprint Debugger](https://dev.epicgames.com/documentation/unreal-engine/blueprint-debugger-in-unreal-engine) informs observed-path overlays; [Penpot Inspect](https://help.penpot.app/user-guide/dev-tools/) informs on-demand details. These are design references, not dependencies. The default remains non-invasive: no target execution, instrumentation, source edits, background collection, or automatic upload. Optional hooks require separate scoped approval and verified removal under the [RPD](rpd.md#optional-hook-contract).
