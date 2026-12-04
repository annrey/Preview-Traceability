# TraceBlueprint vision

Make software review feel like walking through a building with its plans in hand. Start where someone notices an issue: a changing status, a dialogue choice, a camera cut, a scene object, a missing animation, or a control. Reveal the parts behind it, their neighbors, and the evidence for how they connect.

The board should help a reviewer who cannot read the whole codebase and still give an engineer or agent enough detail to verify the claims. The preview, 2D map, 3D context, and evidence panel should carry the same selected identity. When it no longer resolves, report that instead of selecting a nearby substitute.

- **Reveal the next layer.** Start with the product surface, then expose composition, logic, and evidence on demand. Use 3D to explore layers and scene context; use 2D to read a precise path.
- **Show the result of a step.** Borrow TouchDesigner's node-preview idea: preview the relevant screenshot crop, state change, or recorded test without leaving the selected object. The board's links explain software; they do not execute it.
- **Review the change, not just the graph.** Put before and after side by side. Show what was observed, what changed in source, and which test was run. Keep the original finding readable after the live project moves on.
- **Share one point of reference.** A designer, tester, engineer, and agent should reopen the same evidence without reconstructing the conversation.

Penpot and FigCraft inform canvas ergonomics. TouchDesigner informs previews at intermediate steps. Graphify and D3 inform exploration, not evidence semantics. TraceBlueprint is not intended to replace a design editor, game engine, or general task manager.

[Product requirements](rpd.md) · [Roadmap](roadmap.md)
