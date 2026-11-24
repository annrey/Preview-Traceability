# Relation consistency contract

A review of `main` (f3b3c85) found that the same relation could reach
different conclusions in the path query, the impact analysis, and the
graph views. This document records the single contract all three now
share, and the decisions that were not obvious.

## One edge lifecycle everywhere

Every consumer — Rust CLI, Rust HTTP, the Inspector, the relationship
list, the diff overlay — resolves an edge's state identically:
`confirmation.state` when present, else `inferred` when the flag is set,
else `declared`. Rust computes this once in `Edge::edge_state` /
`Edge::is_unconfirmed`; TypeScript mirrors it in `edgeState` /
`isUnconfirmedEdge` (`web/src/graph.ts`). An edge is *unconfirmed* when
its state is `inferred`, `unresolved`, or `stale`.

Dependency traversals (`impact`, the Inspector's logical dependencies,
the logic `trace`) follow only `declared` or `confirmed` edges.
Unconfirmed links are not traversed past and are reported as
*candidates*, separately from dependents:

- `/api/impact` returns `candidates` and `candidatesTotal` alongside
  `items`/`total`. A candidate is an object one unconfirmed link away
  from the confirmed reachable set, reported at the nearest such hop —
  and the unconfirmed hop counts toward the same three-hop bound, so a
  candidate past `maxHops` is not listed (the Inspector's `candidates`
  helper applies the identical cap).
- The Inspector lists "Candidate links · unconfirmed" under logical
  dependencies instead of folding them into the dependency list.
- `path` already refused to treat an unconfirmed `calls` edge as a
  declared path and reports `inferred_only`; that behavior is unchanged.

**Open question:** chains of two or more unconfirmed hops are not
reported at all — a candidate's own unconfirmed dependents stay
invisible. This keeps the confirmed/candidate split unambiguous, but a
future review may want speculative chains listed with explicit
markers.

## One locator judgment

A `source` counts as provided only when `single_line_label(value, 256)`
accepts it: a string, trimmed non-empty, at most 256 chars, no control
characters or line separators. `codeLinks` counts when the list is
non-empty. Rust exposes this as `Node::display_source`; the workbench
mirrors it in `sourceLabel`/`hasLocator` (`web/src/graph.ts`). The path
query, project index, and Inspector all use the same predicate, so an
empty string or non-string `source` now surfaces as a
`source_not_provided` gap instead of passing silently. A locator still
means "has a pointer", never "verified".

## One typed bundle for CLI and HTTP

`path` used to re-parse the raw bundle JSON; the HTTP handlers used the
validated `Bundle` struct. Both now deserialize once into `Bundle`
(`serde_json::from_slice`), so the CLI and `/api/path` apply identical
validation and relation semantics. `tests/cli-http-parity.mjs` pins the
parity — one fixture (`examples/parity.bundle.json`) exercises `path`
(all three statuses: `found`, `inferred_only`, `no_path`), `impact`,
and `index` through the CLI, the HTTP API, and the TypeScript
traversal and locator rules.

## Structured edge identity in diffs

`diffVersions` identifies an edge by the structured `(from, to, type)`
triple (`JSON.stringify`), not a joined display string — IDs containing
"→" no longer collide. A change to an edge's confirmation state is
reported separately in `stateChangedEdges: {before, after}[]`, so a
state flip is one link-state change, not an added+removed pair. The
Space diff overlay and change walkthrough consume the structured
fields.

## One state update drives the mounted view

`pathResult` is the single store for the last path query. Submissions
go through `createPathQuery` (`web/src/path-query.ts`): the newest
submission wins, stale responses are dropped, and the `apply` callback
re-renders whichever view is mounted — Space via `spaceHandle.update`,
2D Logic via `renderLogicMap`, 3D Context via `scene3D.rebuild`. A slow
response issued in one view therefore lands correctly in another.

## One bundle digest, computed server-side

`serve` hashes the raw bundle bytes once at startup and exposes the
digest as the `x-bundle-sha256` response header on `/api/bundle`. The
workbench prefers the header (validated as `/^[0-9a-f]{64}$/`) and only
falls back to WebCrypto when the header is absent — standalone Vite dev
serves no header, so the fallback stays. When no digest is available
the finding editor warns that the export cannot be bound to the exact
bundle bytes; the CLI `review` keeps accepting legacy hashless findings
and marks them `legacyUnverified`, unchanged.
