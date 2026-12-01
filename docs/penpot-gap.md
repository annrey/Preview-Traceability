# Where Preview-Traceability is behind Penpot

Penpot is a design tool. Preview-Traceability is a review workbench. The useful gap is the path a person walks, not the vector editor or the live multiplayer service. Penpot is MPL-2.0. This note does not copy its code or its interface.

Penpot’s path, as described in its [interface guide](https://help.penpot.app/user-guide/first-steps/the-interface/) and [Inspect mode](https://help.penpot.app/user-guide/dev-tools/): the board is in the middle, layers are on the left, and the right panel explains whatever is selected. You can point on the board or find the same layer in the list. Comments sit on the object. Handoff carries the selected layer, its composition, and the measurements a developer needs.

## What this slice changes

The board opens in 3D. **3D / 2D** is the view switch. **Design / Prototype / Inspect** are modes of that board, and the selected object id stays. The left list is grouped into Frontend and Backend logic, opens with the board, and can find an object by name or id. Hovering a 3D sprite names a recorded anchor and does not confirm a call. Notes are saved in the browser and, when the Rust server is running, in `~/.preview-traceability/board.json`. A viewpoint link can carry the note for that same object. An annotation task can be checked off. That check does not confirm a code link.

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

**Finding the object.** The left list opens with the board and is grouped into Frontend and Backend logic. A find field matches a name or an id in that snapshot. Choosing a row selects that object. Choosing the drawing selects the same row. It is still a snapshot index, not a page tree of nested frames.

**What the right panel explains.** Penpot Inspect says how the selected design object is built: layout, spacing, color, assets, and the CSS a developer would copy. PT Details says what the object is linked to, whether that link is confirmed, and where a source anchor or a record was stored. It shows composition only when spacing, color, or assets were recorded.

**Comments versus findings.** A note stays in the browser and, when the Rust server is running, in `~/.preview-traceability/board.json`. The two copies are merged, so a note that exists on only one side stays. The viewpoint link can also carry that note text. Opening a link whose snapshot and object exist adopts the note only when that object has no saved text. A missing id does not receive the note, and the note does not confirm a code link. The link can restore a 3D Context preset or a 3D Space pose. An invalid camera value is ignored.

**One path versus several modes.** Penpot keeps design, prototype, and inspect as modes of the same board. PT splits Preview, 3D, 2D Logic, 3D Context, Flow, and Project Map into separate full views. The object id survives the switch. The surrounding tools do not: Focus and Expand exist on 2D and 3D Context, the prototype tools exist on Preview and 3D Space, and path query is on 3D Space.

**Handoff.** Penpot’s inspect handoff assumes the next person wants the design object’s composition. PT’s handoff carries the snapshot, the stable object id, the mode, the note text when one is saved, and the 3D camera preset or the 3D Space pose. A missing id stays missing. A note is not a confirmed code link.

## What we are not taking

- A vector editor, components, or layout constraints.
- Real-time collaboration, presence, or a comment backend.
- Inspect output that copies CSS or design tokens from the target.
- Treating a design annotation as a confirmed code dependency.

## Next useful step, still on this path

The viewpoint can restore a named 3D Context preset or a 3D Space pose. A missing id still does not receive the note. A declared link is not labeled confirmed.
