# Architecture diagnostics — review iteration

Two Archify source diagnostics (`repo.analysis.html`, TypeScript adapter
snapshot `badfdc4e`; `repo.analysis.html`, Rust adapter snapshot
`c33d222b`) and the implementation blueprint map were captured on base
`cb427f20`, before the state-consolidation PR landed. This note verifies
each flagged signal against merged `main` (`ff9f111`) and records what
was done versus deliberately left.

## Resolved in the consistency PR

The four hotspots the goal table named are now delegating shells:

| Finding | Report | Now on `main` |
|---|---|---|
| `renderDetail` complexity 49 (59 lines) | TS | 19 lines in `main.ts`; view logic moved to pure `detailView`/`detailMarkup`/`linksMarkup` in `web/src/inspector.ts` |
| `createSpace.rebuild` complexity 42 (126 lines) | TS | 15-line orchestrator; atmosphere, simulation, node and edge visuals split into `buildAtmosphere`/`buildSim`/`buildNodeVisuals`/`buildEdgeVisuals` in `web/src/space.ts` |
| `diffVersions` complexity 30 (46 lines) | TS | 5-line entry over `nodeChanged`/`diffNodes`/`diffEdges` in `web/src/graph.ts` |
| `validate` complexity 38 (130 lines) | Rust | 40-line dispatcher with per-section validators in `src/main.rs` |

Alongside the splits, the frontend snapshot/selection/view/query state
was consolidated into `web/src/state.ts`, and `impact`/`index`/path
statuses joined `path` in `tests/cli-http-parity.mjs` on
`examples/parity.bundle.json`.

## Remaining signals — deferred, not defects

Every remaining flag is the analyzer's "more paths than one reader
holds comfortably" warning, not a correctness claim. Current
line counts, ordered by the report's complexity number:

| Function | File | Lines | Complexity |
|---|---|---|---|
| `updateFocusVisuals` | `web/src/scene3d.ts` | 38 | 29 |
| `renderView` | `web/src/main.ts` | 119 | 28 |
| `tick` | `web/src/space.ts` | 67 | 28 |
| `readCapture` | `web/src/capture.ts` | 25 | 28 |
| `renderLogicMap` | `web/src/main.ts` | 67 | 27 |
| `loadImpact` | `web/src/impact.ts` | 30 | 26 |
| `loadPath` | `web/src/path-query.ts` | 12 | 24 |
| `loadProjectIndex` | `web/src/project-index.ts` | 22 | 22 |
| `choose` | `web/src/main.ts` | 37 | 22 |
| `renderAssembly` | `web/src/main.ts` | 32 | 21 |
| `computeSceneLayout` | `web/src/scene3dLayout.ts` | 184 | 21 |
| `updateLabels` | `web/src/scene3d.ts` | 46 | 19 |
| `neighborhood` | `web/src/graph.ts` | 19 | 17 |
| `renderBottomDock` | `web/src/main.ts` | 91 | 16 |

The four `load*`/`readCapture` functions are mostly sequential guard
clauses (fetch → validate shape → assign) — their branch count comes
from input checking, which mirrors the bundle contract rather than
hidden logic; the parity script pins the shared rules they feed
(traversal, candidates, locator), not the loaders themselves.
`renderView`/`renderLogicMap`/`tick`/`updateFocusVisuals`/`renderBottomDock`
are the natural next split candidates if a future pass wants them, in
that order — each now has clean seams (`inspector.ts`, `state.ts`,
`space.ts` builders) showing the pattern to follow.

## Import cycle — accepted

The Rust adapter flags `impact.rs → main.rs → impact.rs` (plus
`path_query.rs`, `project_index.rs`) as a structural cycle. It is the
idiomatic single-binary layout: `main.rs` declares the modules and
shared types (`Bundle`, `ServerState`, `Relation`), and each submodule
imports them via `use super::{...}`. There is no runtime import or
partial-initialization concern — `mod` declarations are compile-time
source relationships, which the analyzer itself notes. No change
planned; if the binary ever gains a library target, the shared types
move to a `model` module and the cycle disappears.

## Consistency follow-ups still open

From the goal table, one item remains structural: a sidecar that writes
a *confirmed* mapping back into the user's codebase is still
unimplemented — design must include the bundle SHA-256 binding, the
export format, version validation, and the pass-through policy for
unknown fields (see `docs/relation-consistency.md` and the parent
session's audit note).
