# 3D Logic Graph Visual & Logical Standard

This document defines the unified visual and logical standard for the `3D Context` view in Preview-Traceability.

## 1. Core Principle: Editorial 3D Schematic, Not Toy Blocks

The 3D view represents a **product prototype surface in front** with its **underlying logic, dependency, and provenance mesh receding behind it along the Z axis**.

- **No default solid cubes**: Nodes are rendered as ultra-thin floating 3D logic cards (editorial schematic plates with hairline borders, semantic accent bars, and crisp surface typography), not thick shadow-casting blocks.
- **Volume only with semantics**: Elevated geometry or alert framing is reserved for meaningful states (e.g., active focus lift, `status: "missing"` dashed warning frame, or future user-requested volumetric entities).
- **Single-focal clarity**: Following editorial diagram principles, only the selected node and its 1-hop neighborhood carry full chromatic accent; non-focal background nodes and edges recede to low-contrast blueprint lines so complex graphs stay legible.

---

## 2. Spatial Coordinate Standard (Z-Axis Exploded Axonometric)

| Plane Index | Name | Z Coordinate | Included Node Kinds | Role |
|---|---|---|---|---|
| `0` | **Surface** | `+4.4` (front) | `target`, `component` | Mapped product prototype plane facing the viewer |
| `1` | **Logic & Architecture** | `0.0` (middle) | `decision`, `service`, `data`, other non-records | Dependency, service call, data read, and rule mesh behind the surface |
| `2` | **Provenance & Evidence** | `-4.4` (back) | `evidence`, `session`, `agent`, `action` | Supporting records, review notes, and audit trail |

- **Plane geometry**: Upright translucent blueprint frames (`XY` planes stacked along `Z`) with hairline perimeter strokes and subtle corner/grid ticks.
- **Intra-plane packing (dense-graph rule)**: Nodes within each plane are arranged in a deterministic multi-column `XY` grid (`cols = 1` when `n <= 2`, otherwise `clamp(ceil(sqrt(n)), 1, 4)`), grouped vertically by kind priority (`decision` → `service` → `data` in Plane 1; `target` → `component` in Plane 0; `evidence` → `session` → `agent` → `action` in Plane 2) so dense planes stay compact and never stretch into an unreadable strip.

### 2.1 Rendering Scope (Neighborhood Slice)

The graph views never render the full snapshot at once. Both the 2D `Logic` map and the 3D `Context` scene render only the **neighborhood slice**: a 2-hop BFS expansion from the currently selected node, capped at **15 nodes / 24 edges** (`neighborhood(version, selected, filter)` in `web/src/graph.ts`). Bundle authors must assume: (a) nodes beyond 2 hops of the selection are absent, not merely hidden; (b) a large bundle is silently truncated — the dock scope hint reads `· partial` when truncation occurred; (c) selecting a node re-slices around it, so the projection is always centered on focus, not on the whole graph. When every node is reachable within 2 hops and under the caps, the slice contains the entire snapshot — `· partial` only signals actual truncation. The scope hint lives in the bottom dock and is hidden on viewports ≤ 960px wide, where truncation is not surfaced visually.

---

## 3. Node Visual Standard

| State / Kind | Morphology | Border & Fill | Accent Token |
|---|---|---|---|
| Default node | Thin 3D card (`2.12 × 0.78 × 0.036`) | Hairline solid border, dark blueprint fill, left semantic bar, high-DPI surface text (`kind` + `label`) | By `nodeColor(node)` |
| `status: "missing"` | Thin hollow alert card | Dashed coral border, `[MISSING]` badge, translucent fill | `#ea786f` |
| Selected (focal) | Forward Z-lift (`+0.22`) | Luminous accent frame + crisp halo outline, 100% opacity | Node accent |
| 1-hop adjacent / hovered | Standard depth | Crisp border & full legibility (~92% opacity) | Node accent |
| Non-focal background | Standard depth | Muted low-contrast blueprint card (~30% opacity) | Desaturated slate |

---

## 4. Relationship & Dependency Standard (All Code-Graph Topologies)

### 4.1 Semantic Line Styles

| Edge Group | Recorded Types | Line Style | Color Token | Meaning |
|---|---|---|---|---|
| **Logic** | `dependsOn`, `calls`, `readsFrom` | **Solid** schematic curve + directional cone | `#76c7ee` (cyan) | Runtime/structural code & design dependency |
| **Provenance / Evidence** | `supportedBy`, `derivedFrom`, `affects`, `documentedBy`, `recordedIn`, `performedBy` | **Dashed** schematic curve + directional cone | `#eed093` (amber) | Audit, documentation, derivation, and evidence links |
| **Other / Custom** | Any custom type | **Dotted** fine curve + directional cone | `#9cafbf` (slate) | Unclassified explicit link |

### 4.2 Topological Routing Rules

1. **Direction fidelity**: Arrowheads always point strictly along the recorded `from → to` direction (including `affects`, which is stored `evidence → target`).
2. **Cross-layer piercing edges** (`plane(from) !== plane(to)`): Smooth 3D Bezier curves piercing between Z-planes, leaving the back/front anchor face cleanly with mild arc separation.
3. **Intra-layer edges** (`plane(from) === plane(to)`): Arched slightly forward along `+Z` off their shared plane so curves and directional arrowheads stay visible in front of sibling cards.
4. **Parallel multi-edges & bidirectional cycles** (`A → B` and `B → A`, or multiple typed edges between `{A, B}`): Grouped by unordered pair `{min(from,to), max(from,to)}` and fanned into symmetric perpendicular lanes (`laneOffset = (slot - (count - 1) / 2) * step`) so parallel edges and cycles never overlap.
5. **Self-loops** (`from === to`): Compact loop anchored at the upper-right corner of the card, arching `+0.42` toward the viewer on every plane, returning cleanly to the card's right edge with an arrow and apex `edge.type` label.
6. **Edge label visibility**: Exact `edge.type` badges render only for edges incident to the currently selected or hovered node, keeping dense graphs free of label clutter while preserving exact relation semantics on inspection. (The 2D `Logic` map deliberately renders all edge labels at all times — 2D optimizes for scan efficiency, 3D for focal hierarchy.)

---

## 5. Camera & Interaction Standard

- **Default (`3D`)**: Low-elevation 3/4 axonometric angle from `(+X, +Y, +Z)` so the **Surface** plane sits cleanly in front-left and the **Logic** and **Evidence** planes recede behind it in depth. The active preset is highlighted in the dock.
- **Top (`Top`)**: Plan view looking down across the three Z-planes to compare cross-layer fan-out and depth separation.
- **Focus (`Focus`)**: Smooth fly-to framing the selected node and its immediate Z-piercing links.
- **Filter refit**: Switching `All / Logic / Evidence` refits distance to the new bounding volume **while preserving the user's current viewing angle**.
- **On-demand rendering**: Zero idle RAF loop; frames render only on interaction, animation, resize, or graph updates.

---

## 6. Interaction Semantics & Known Gaps

- **Selection refocuses the scene**: Clicking any card re-slices the neighborhood around it and flies the camera to the `Focus` preset — a deliberate neighborhood-centric model, not a persistent full-graph layout. The Inspector opens on every 3D selection (near-fullscreen overlay on narrow viewports).
- **Keyboard accessibility gap**: 3D cards are pointer-raycast only — no `tabindex`, no keyboard camera control. Keyboard-only users should use the 2D `Logic` map (full `role="button"` + Enter/Space support) or the Nodes drawer to change selection; edge-type labels are hover/focus-only in 3D and not reachable without a pointer.
