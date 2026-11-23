# Project Index Contract

The project map and the issue review use the same bundle. A browser result, a CLI result, and a finding name an object by its **snapshot ID and node ID in the selected bundle**. The same pair in a different bundle does not identify the same artifact. Source hints are navigation aids, not proof of the original revision or runtime execution.

| Module | Responsibility | Boundary |
| --- | --- | --- |
| Bundle model | Validate snapshots, nodes, and relationship types. | Do not infer facts from a missing edge. |
| Project index | Search node IDs, labels, and source hints within one snapshot. | Return a small, deterministic result; do not return excerpts. |
| Viewer | Browse the project map, select a result, or start from a visible object. | Use the index API instead of maintaining a second search index. |
| Review | Resolve a finding's anchor and list direct records. | A dependency, reported runtime ID, and verified action are different. |
| Future adapters | Map authorized source exports into the bundle contract. | Preserve native IDs and source distinctions. Do not add provider rules to the viewer. |

## One query, two entry points

```sh
cargo run --locked -- index examples/demo.bundle.json v2 target:cta
```

With the built-in demo served by Rust:

```text
GET /api/project-index?snapshot=v2&q=target%3Acta
```

Both return the same versioned object for the same bundle, snapshot, and search term:

```json
{
  "schemaVersion": 1,
  "snapshotId": "v2",
  "query": "target:cta",
  "total": 1,
  "items": [
    {
      "id": "target:cta",
      "label": "Auto-assemble",
      "kind": "target",
      "source": "web/src/main.ts :: wireAssembly"
    }
  ]
}
```

Omit the query for a project overview. The search matches a lowercased substring of the node ID, label, or source hint. An exact ID match comes first; other matches are sorted by node ID. The result is capped at 50 nodes, and `total` counts matches before the cap. The query is limited to 128 Unicode characters before trimming. The reported query is trimmed but not lowercased.

A successful empty result differs from a failed query. HTTP errors return `{"error":{"code":"…","message":"…"}}`: `invalid_query` (400), `missing_snapshot` (400), or `snapshot_not_found` (404). The CLI reports the same failure on standard error with a nonzero exit and no JSON result. A source hint, when present, is single-line display text of at most 256 characters. A source hint is omitted if it is empty, is not text, or contains control characters after trimming. The index neither reads the referenced file nor follows a URL. Raw development notes and source contents are not returned by the index.

## First walkthrough

1. In the **Project Map**, search for `Auto-assemble`, then open the result. The node ID is `target:cta` in v2, the same anchor used when a reviewer starts at the runnable preview.
2. Inspect the logic from the button to the placement service. Its manually checked source hint points to `assemble` in `web/src/assembly.ts`. The service's development record remains a separate, synthetic link.
3. Search from the CLI using the same query. Compare the result's node ID and source hint with the browser. Select a different snapshot and repeat; an old result must not navigate the new snapshot.

The first index is in-memory over the selected bundle. It does not scan a repository, retrieve Codex sessions, execute imported apps, or reattach an original run from a matching run ID. A captured run requires its own receipt. The Vite-only preview can still run the synthetic assembly, but project indexing needs the local Rust server.
