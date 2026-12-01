# Where Preview-Traceability is behind Penpot

Penpot is a design tool. Preview-Traceability is a review workbench. The useful gap is the path a person walks, not the vector editor or the live multiplayer service. Penpot is MPL-2.0. This note does not copy its code or its interface.

Penpot’s path, as described in its [interface guide](https://help.penpot.app/user-guide/first-steps/the-interface/) and [Inspect mode](https://help.penpot.app/user-guide/dev-tools/): the board is in the middle, layers are on the left, and the right panel explains whatever is selected. You can point on the board or find the same layer in the list. Comments sit on the object. Handoff carries the selected layer, its composition, and the measurements a developer needs.

## What this slice changes

The board opens in 3D. **3D / 2D** is the view switch. **Design / Prototype / Inspect** are modes of that board, and the selected object id stays. The left list is grouped into Frontend and Backend logic and follows the canvas selection. Notes are saved in the browser and, when the Rust server is running, in `~/.preview-traceability/board.json`. An annotation task can be checked off. That check does not confirm a code link.

## What already lines up

| Penpot | Preview-Traceability now |
| --- | --- |
| Point at the thing on the board | Preview, 3D Space, and the logic map all select by object id |
| Layer list as another way in | Nodes drawer lists the snapshot and can select the same id |
| Right panel follows the selection | Details opens on the selected object: reading, links, finding |
| A comment attached to the object | Mark leaves a note on the preview; the finding lists those notes |
| Switch representation without losing the selection | **3D** and **2D** keep the snapshot and the object id |

## What is still less direct

**Opening.** Penpot opens on the board. PT opens on 3D Space, with the prototype as an overlay. The board is not the first full surface. Preview is one more click.

**Finding the object.** Penpot’s layer tree is always there, indented by the page, and the canvas highlight and the tree row move together. PT’s node list is behind a Nodes button. It is a flat snapshot index, not a page-and-layer tree. Search lives in Project Map, which is another mode, not the left edge of the board.

**What the right panel explains.** Penpot Inspect says how the selected design object is built: layout, spacing, color, assets, and the CSS a developer would copy. PT Details says what the object is linked to, whether that link is confirmed, and where a source anchor or a record was stored. It does not describe visual composition, and it should not pretend an inferred link is a measured layout.

**Comments versus findings.** Penpot comments stay on the board and are part of the file other people open. PT notes stay in the page until reload. The finding download carries the author’s fields and a viewpoint link (`snapshot`, `object`, `mode`). It does not yet restore the note text for a second person, and it does not restore a 3D camera pose beyond the named preset.

**One path versus several modes.** Penpot keeps design, prototype, and inspect as modes of the same board. PT splits Preview, 3D, 2D Logic, 3D Context, Flow, and Project Map into separate full views. The object id survives the switch. The surrounding tools do not: Focus and Expand exist on 2D and 3D Context, the prototype tools exist on Preview and 3D Space, and path query is on 3D Space.

**Handoff.** Penpot’s inspect handoff assumes the next person wants the design object’s composition. PT’s handoff has to carry a different set: the snapshot, the stable object id, whether each link is confirmed, and whether a run receipt exists. A missing id must stay missing. Penpot does not have that evidence rule, and PT does not yet have Penpot’s “open the file and the comment is still on the layer.”

## What we are not taking

- A vector editor, components, or layout constraints.
- Real-time collaboration, presence, or a comment backend.
- Inspect output that copies CSS or design tokens from the target.
- Treating a design annotation as a confirmed code dependency.

## Next useful step, still on this path

Make the left edge able to find the selected object without leaving the board, and make a saved note survive in the viewpoint the next person opens. Those two close the handoff gap. They do not require Penpot’s editor.
