# Bounded path query candidate

The implemented slice supports one directed, declared `calls` hop through the CLI and HTTP API, and displays that same result in 2D Logic and 3D Space. The broader multi-hop behavior described below remains a design candidate.

Start with an object selected in Preview and a stable destination ID in the same selected snapshot. A Rust query shared by a CLI command and an HTTP endpoint could return a deterministic shortest directed path, using a fixed maximum hop count and a fixed visited-node budget. Sort candidate edges by `(from, type, to, inferred)` before breadth-first traversal. Preserve the original direction and relation type; do not infer connections from positions in Space.

The response should include the snapshot ID, start and destination IDs, query bounds and policy, ordered node IDs and typed edges, and the raw node or edge source fields actually present. Do not invent a commit, path, line, or provenance. Report missing source or missing evidence as gaps. Exclude inferred edges by default; an explicit opt-in may return them marked on each hop and must not count them as confirmed. Direct declared records do not establish authenticity or causality.

Distinguish a found path, an unknown snapshot or endpoint, exhaustion without a path, and an incomplete search caused by a budget. A depth bound that truncates reachable edges must not be reported as a definitive absence. If multiple paths have equal length, the ordering above makes selection reproducible for the same bundle. A future implementation should document whether and how duplicate edges are identified.

Pass the exact successful response to Space, focus the selected start and highlight nodes by stable ID and edges by their recorded typed identity. Ensure the path is included even if the ordinary neighborhood limit would hide a hop; show a textual path and gaps alongside the visualization. Reset the result on snapshot or selection changes. Preserve the existing prototype selection interaction and keep declared relationships separate from any future runtime observations; only attach a commit to a source location when the bundle actually supplies it.

Acceptance requires synthetic cases for direct, multi-hop, multiple equal paths, unknown endpoints, no path, depth and work limits, inferred-only routes, missing source and missing evidence; compare CLI and HTTP JSON and then verify that the same IDs and edge identities are visibly highlighted in a real browser. This avoids claiming the existing neighborhood view is a shared path query.
