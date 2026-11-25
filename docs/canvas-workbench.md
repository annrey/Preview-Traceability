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
