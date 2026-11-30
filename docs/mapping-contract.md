# Non-Invasive Mapping

Status: design boundary and implementation plan. The current canvas runs only its own synthetic fixture. Imported bundles represent selected objects and relationships; they do not run or instrument the target.

## Keep the target untouched

Read only the artifacts or source locations the user selects. Keep mappings, index output, and findings in separate workbench files. Default mapping does not inject scripts, add SDKs, edit the target, attach a debugger, or execute imported HTML. A future temporary test hook is a separate exception requiring explicit approval and removal verification under the [RPD hook contract](rpd.md#optional-hook-contract); it is not implemented or needed for mapping. Do not collect session history or transfer project content automatically.

Possible inputs are an authorized screenshot or recording, an existing UI or scene export, a workflow diagram, a selected source snapshot, or an independently supplied run receipt. A screenshot can show what was visible; it cannot prove which function executed. An existing run receipt can support an execution claim only within its captured scope.

## Resolve the presentation before linking logic

| Stage | Inputs | Output and boundary |
| --- | --- | --- |
| Pin to a revision | Selected artifact, captured version, stable identity when supplied | Record the captured version. A future digest of the exact bytes can reject wrong-file matches; it does not authenticate a source. |
| Locate the object | Explicit object key, a selector from a supplied tree, or a region in a captured frame | Prefer a user-confirmed map and exact keys. Store a frame region as a locator, not as cross-version object identity. |
| Suggest code candidates | Existing references, source paths and symbols; later static parsing of selected files | Return a bounded list of candidates and why they matched. A syntax match is not an observed runtime call. |
| Confirm or leave unresolved | A reviewer selection, multiple candidates, or no sufficient match | Confirm only explicit mappings. Keep ambiguous and unresolved results distinct; never choose by label similarity alone. |
| Navigate either way | Confirmed typed links in the selected snapshot | Show incoming and outgoing links; use reverse dependency traversal only for structural impact. A mention, finding, or run receipt is not a dependency. |

A minimal sidecar describes the selected snapshot, a stable object ID, the artifact locator, and an optional source anchor with relative path, revision, and symbol. The locator may vary by adapter; the object ID and recorded relationship semantics do not. An imported note may reference an object without being appended to the target artifact.

## Implementation order

1. Start with a captured storefront screen and manually confirmed hotspots. Keep the imported artwork and JSON read-only. Two buttons with the same label must still be distinguishable by their stable keys or by explicit reviewer selection.
2. Use exact existing identifiers and supplied scene/export structure next; retain alternatives when suggestions are ambiguous. In a new revision, keep the original anchor and show it as unresolved or ask for reconfirmation rather than moving it silently.
3. Try a static syntax adapter only when a concrete mapping task needs it. Use parsed facts as structural leads; preserve file/range and extractor identity. Treat OCR, string similarity, and visual matches as optional candidate ranking, never automatic confirmation. Do not add a vector store or run-time hooks for the first import. Local small-model candidate ranking under this rule is the current milestone prototype; see [local-model-candidate-mapping](local-model-candidate-mapping.md).

References: the [W3C Web Annotation Data Model](https://www.w3.org/TR/annotation-model/) separates selectors from the state of the target; [Tree-sitter queries](https://tree-sitter.github.io/tree-sitter/using-parsers/queries/1-syntax.html) provide syntax matches, not execution evidence; [Graphify](https://github.com/Graphify-Labs/graphify) separates extracted and inferred relationships. These are design references, not bundled dependencies.

## Captured screenshot: first supported locator

```sh
cargo run --locked -- validate examples/captured-orders.bundle.json
cargo run --locked -- serve examples/captured-orders.bundle.json
```

The example is synthetic. In the read-only capture, the two controls are both labeled **Review**. The upper hotspot resolves to `target:review-draft`, then to `reviewDraft`; the lower hotspot resolves to `target:review-ready`, then to `reviewReady`. The corresponding functions are supplied as separate fixture source. The canvas does not execute them.

The two rectangles are deliberately sloppy and overlap in the band between the buttons (native y 300–328). A pointer hit inside the shared band matches both regions: the viewer presents both qualified candidates — **Queue draft** and **Open ready order** — and neither selects nor marks anything until the reviewer chooses one. Hits outside the band still route directly. Hit resolution is geometric and sorted by node ID, so it does not depend on the order rectangles are recorded or painted in. Keyboard activation targets the deliberately focused rectangle and stays direct.

An optional snapshot `capture` contains `pngBase64`, `width`, `height`, and `hotspots`. Each hotspot contains `nodeId`, `x`, `y`, `width`, and `height`. Coordinates are integer pixels from the upper-left of the native image; the viewer scales each rectangle relative to the frame. A hotspot requires an explicit, unique target ID in the snapshot, not a unique visual label. Use is disabled; Select and Mark are available.

The contract accepts only raw Base64 PNG, no external URLs, HTML, or SVG. It bounds the encoded image to 1 MiB, dimensions to 4096 pixels per side, and hotspots to 1000. It compares the declared size with the PNG header and validates rectangles against that size; decoding the actual image remains the browser's responsibility. The index, inspect, and review reports do not copy the capture bytes.

### What to borrow from open source

| Reference | Reuse the idea | Do not assume |
| --- | --- | --- |
| [Label Studio](https://github.com/HumanSignal/label-studio) and its [rectangle format](https://labelstud.io/tags/rectanglelabels) | Preserve native dimensions and scale the boxes separately. | A region label establishes code identity. |
| [Annotorious](https://github.com/annotorious/annotorious) | Keep image annotations separate from the raster; consider it when freehand region editing is needed. | Existing graph objects need a generic annotation editor in this increment. |
| [ast-grep](https://github.com/ast-grep/ast-grep) | Search selected source by syntactic shape and provide candidate locations. | A syntax pattern automatically binds a hotspot to an implementation. |
| [Mozilla source-map](https://github.com/mozilla/source-map) | Resolve a generated source location to its original location when the user supplies its matching map. | A source map alone identifies the code behind a screenshot pixel. |

These references do not run inside this workbench. No upstream application or code has been added.

A bundle edge may carry an optional `inferred` flag for a relationship an importer asserted but a reviewer has not confirmed, plus an optional `confirmation` object — `{state: "confirmed" | "unresolved" | "stale", note?, sinceVersion?}` — recording its review lifecycle. `sinceVersion` must name a snapshot in the same bundle. An explicit `confirmed` state overrides the `inferred` origin flag; `unresolved` and `stale` keep the link unconfirmed. The viewer labels and dashes links by state, and review output, path queries, and dependency traversals keep unconfirmed links out of confirmed evidence while preserving the recorded relation: `impact` and the Inspector list objects reachable only through an unconfirmed link as separate candidates instead of dependents. `docs/relation-consistency.md` records the shared rules.

A bundle node may carry two controlled channels for importers, agents, and later adapters. `pluginData` is a bounded key/value map for adapter metadata such as adapter identity or locator regions: keys must be namespaced (`name.subkey`, ≤64 chars), values are single-line text (≤500 chars), at most 50 entries. `codeLinks` is a bounded list (≤10) of structured source anchors `{path, symbol, language?, revision?}` — the canonical source-anchor form; `source` remains a free-text legacy hint for adapters that cannot express structure, and consumers should prefer `codeLinks` when both are present. A `source` counts as a locator only when it is a bounded single-line label; an empty or non-string `source` reports as not provided everywhere (path gaps, index, Inspector). Order carries no priority, so the Inspector preserves bundle order for display only and diffs compare the set. Both are read-only display data: they render in the Inspector but are never echoed into `review` output or exported findings, so adapter bookkeeping cannot masquerade as evidence. `validate` can resolve `codeLinks` read-only against an explicitly supplied `--source-root` and optional caller-supplied `--source-revision`; without that root they are reported `notChecked`, never implicitly verified, and even a `resolved` result means syntactic presence rather than proof of the root's actual revision, source authenticity, or execution. When candidate mapping refreshes scan metadata onto an existing module node, non-`scan.*` adapter entries have capacity priority: the complete fresh scan metadata set is copied only if it fits within the 50-entry cap without evicting those entries, and otherwise all scan cache entries are omitted for that node. The scan bundle and candidate-edge provenance remain the authoritative ranking record.

An evidence node may carry one optional `check` object — `{revision, method, expected, observed}` — recording one verification of the object the evidence links to. `revision` must name a snapshot in the same bundle: a check applies to one revision, never to the object in general. `method` is a bounded single-line label for how the check ran (conventional values: `cli`, `simulated`, `browser`); `expected` and `observed` are bounded single-line text. A check object rejects unknown fields and is valid only on evidence nodes.

Absence is narrow, and the two absences are different statements. Omitting `check` entirely means the record carries no structured check — displayed as **No check recorded**. A check with `method` and `expected` but a blank `observed` identifies a check whose execution did not occur — displayed as **Not run**; it never counts as evidence content and never closes an evidence gap. A check whose `observed` differs from its `expected` is still a record, not a verdict the workbench computes — the viewer displays both texts as recorded and never promotes an observed result into proof of correctness.

The `scan` command drafts a bundle from a TypeScript/JavaScript source tree: one module node per source file (`.tsx`/`.jsx` as components, other sources as services), `dependsOn` edges from relative import specifiers — every edge marked `inferred`, so scanned structure enters review as unconfirmed candidates and never as confirmed mapping. External package imports produce no links, because they name dependencies rather than project structure. The scan never executes, instruments, or modifies the scanned project; it is a drafting step whose output a reviewer must confirm before it can serve as evidence.

Unknown fields on nodes, edges, versions, and the bundle root are tolerated at validation so older and newer adapters keep exchanging bundles across compatible schema increments; `inspect` surfaces them on the selected object and edges, while `path` projects only the fields it needs. The bundle schema version is release semver: current writers emit `"1.0.0"`, while integer `schemaVersion: 1` is a permanent legacy spelling of the same v1 structure. Stable major-1 minor/patch versions newer than the binary are accepted as compatible because minor versions may only add optional fields and patch versions may not change structure or meaning. Pre-release schema versions and other major versions are unsupported. `preview-provenance migrate <input> <output>` demonstrates the committed migration path: it rewrites only the legacy integer marker to `"1.0.0"`, preserves unknown additive fields semantically, rejects duplicate object keys, validates the result, and refuses to overwrite an existing output. Findings, `codeLinks`, and `confirmation` objects do reject unknown fields. The controlled `mappingCandidate` edge object is bounded and validated because review output preserves its extractor/model provenance for candidate review. An `inferred` origin flag stays on an edge after a reviewer confirms it (`confirmation.state: "confirmed"`) to preserve where the link came from.

### Distinguish identical presentation labels without changing the artifact

A node can declare a separate `contextLabel` for the reviewer. The two **Review** labels remain unchanged in the synthetic screenshot and in the original node labels. The workbench names the upper hotspot **Queue draft** and the lower one **Open ready order**. Search, inspection, and finding entry can use this context; the actual links still use stable node IDs.

Searching for `Review` still returns both targets. Searching for `Queue draft` prioritizes the target with that explicit context. This is a deterministic search over supplied metadata. It does not create a mapping, certify a candidate, or replace the currently selected target.
