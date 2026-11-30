# Append a later scan to the same bundle

**Outcome:** A TypeScript or JavaScript tree can stay in one local bundle across passes. `scan <root> <snapshot> --into <bundle>` adds a snapshot. A confirmed edge is copied only when the same endpoints and type are still present. The earlier snapshot is not rewritten. A new edge stays unconfirmed. A stale decision is not copied.

**Pinned inputs:** Implementation [`be935fe`](https://github.com/annrey/Preview-Traceability/commit/be935fe) on `cursor/scan-iterate-f430`, based on [`ce560a1`](https://github.com/annrey/Preview-Traceability/commit/ce560a1), the squash of [#61](https://github.com/annrey/Preview-Traceability/pull/61). The command proof used a temporary tree with `a.ts`, `b.ts`, and `c.ts`. Nothing from another repository was committed.

## Checks

| Check | Result |
| --- | --- |
| Confirmed edge survives the next scan | **Verified.** After `confirm` of `module:src/b.ts` → `module:src/a.ts`, the second snapshot copied `confirmation.state` `confirmed` and `sinceVersion` `first`, and kept `inferred` true. |
| A new import stays unconfirmed | **Verified, negative.** `module:src/b.ts` → `module:src/c.ts` has no confirmation. The command reported `carriedConfirmed` 1 and `freshEdges` 1. |
| The first snapshot is unchanged | **Verified.** Its edge was still confirmed after the append. |
| A repeated snapshot id is refused | **Verified, negative.** The second `scan ... second --into` returned `error.code` `conflict`. |
| A stale decision is not carried | **Verified, function level.** The unit fixture keeps a stale reverse edge off the next snapshot and does not mark the new copy confirmed. |
| Findings and the scanned tree | **Not rewritten.** `--into` changes the project bundle file, so an older finding still verifies only against the archived bytes it was saved with. The source tree was not modified. |

`cargo test --locked`: 189 passed. `cargo clippy --locked --all-targets -- -D warnings` passed.
