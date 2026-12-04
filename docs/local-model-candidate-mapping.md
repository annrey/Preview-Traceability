# Local small-model candidate mapping

> Historical prototype record, not current instructions. The downloader and the model-backed candidate generator were retired for the Codex-only release. Existing candidate provenance and local review checks remain supported.

Status: synthetic prototype implemented, with one directional dogfooding proof and one reconstructed structural-ranking benchmark. The local ranker now generates reviewable candidate drafts for the milestone fixture. An isolated AI reviewer proxy completed one real UI-regression mapping in 3m20s, and structural ownership signals moved the reconstructed correct candidate from rank 5 to rank 1. Scan extraction is now parser-backed (`typescript-parser-v2`) for TypeScript/JSX lexical structure; human fresh-reviewer timing, generalized precision, independent real-project proof, and render/dataflow provenance remain open. The `pluginData` metadata-cap policy is now deterministic: adapter metadata wins capacity and fresh scan facts are copied all-or-none. This page records what we learned, what was built, and what the evidence does and does not prove.

## 1. Finding: how cognee builds graphs with local small models

[cognee](https://github.com/topoteretes/cognee) (Apache-2.0) is an open-source agent-memory platform that builds knowledge graphs from documents. Its relevant pipeline, described in [Small Models in AI Memory](https://www.cognee.ai/small-models-in-ai-memory) (2026-11-11):

- **LLM-free extraction is possible locally.** The open-source version uses GLiNER — a DeBERTa-v3-derived encoder — to extract entities and relationships on CPU, and FastEmbed for embeddings. No LLM API key is required for extraction and retrieval.
- **The small model is noisy and must be tamed.** GLiNER requires entity types as input. Cognee builds a "document sketch" — a short sample of each document's most information-dense sentences — to select entity types per document, and drops relationships whose endpoints cannot be identified unambiguously.
- **Measure usefulness, not extraction fidelity.** They evaluated not only what was extracted against an LLM baseline but how much the noisy graph helped retrieval. A imperfect-looking graph can still carry useful signal once noise is controlled.
- **Cost and speed claims are internal.** Their evaluation reports roughly 30× faster extraction per chunk than an estimated LLM baseline and about $570/GB of avoided API cost. These are the vendor's internal numbers, not independently verified here.
- **LLMs still write the answers.** Small models handle extraction and retrieval; frontier models handle completion. The decomposition into small measurable stages is the point, not the elimination of large models.

## 2. What transfers to Preview-Traceability

Our problem is different from cognee's: they extract a graph from a text corpus; we anchor a visible object in a captured artifact to implementation references across revisions. The transferable pattern is **small-model candidate generation inside a deterministic trust boundary**:

| cognee pattern | Adaptation for mapping candidates |
| --- | --- |
| GLiNER entity extraction with user-defined types | Extract or rank object mentions (visible labels, control purposes, source symbols) against the bundle's stable IDs and `contextLabel` values |
| Document sketch selects entity types per document | An "artifact sketch" — the capture's visible text, the scan's symbol list, the diagram's node labels — bounds what the model may propose |
| Relationships with ambiguous endpoints are dropped | A candidate with multiple plausible targets stays `unresolved`; a candidate whose revision or digest does not match stays `stale` or invalid. The model never resolves ambiguity by confidence alone |
| Noisy graph still helps retrieval | A candidate ranking that is wrong sometimes still cuts reviewer time, if wrong candidates are visibly labeled and cheap to reject |
| Small local models first, large models optional | The prototype runs fully local; no LLM API dependency for candidate generation |

## 3. What does not transfer

- **cognee is not a dependency candidate.** It is a Python agent-memory platform with vector and graph stores. Adopting it would pull a Python runtime and storage infrastructure into a Rust/TypeScript read-only workbench whose core is identity anchoring, not corpus memory. We borrow the pattern, not the project. No cognee code is copied.
- **Text NER does not solve pixel-to-implementation mapping.** GLiNER-class models extract entities from text. A screenshot region becomes mappable text only through supplied structure, OCR, or visible labels — and the [mapping contract](mapping-contract.md) already classifies OCR, string similarity, and visual matches as candidate ranking only, never automatic confirmation.
- **No model output is evidence.** Everything a local model proposes enters the existing `inferred` / `confirmation` lifecycle exactly like `scan` output today: unconfirmed until a reviewer confirms it. Model confidence is not a confirmation basis.

## 4. Prototype scope

The first prototype is a **local candidate ranker**, not a knowledge graph:

1. Inputs: the visible text and `contextLabel` of capture hotspots, the symbol list produced by `scan`, and existing stable object IDs with their `codeLinks`.
2. A local embedding or small encoder model scores each `{visible object, source symbol}` pairing. Conservative scan structural facts — visible UI text ownership, form-control construction, event ownership, serialization overlap, and dependency direction — are added as bounded ranking-only signals, and the top N candidates per object are returned. A capture label token matches visible text when it has at least three characters, or when it is a two-character Han word. A two-character Latin token such as `ok` does not. A longer Han string stays one token.
3. Each candidate records its extractor identity, model version, input digest, score, and matched fields, so a reviewer can see why it matched.
4. Candidates are written to the draft bundle as `inferred` edges only. Multiple high-scoring candidates for one object produce an unresolved state, not a silent choice.
5. The pipeline runs locally with no network calls and no target execution, consistent with the non-invasive boundary.


## 5. Implemented prototype evidence

The implementation uses the Rust [fastembed-rs](https://github.com/Anush008/fastembed-rs) 7.8.0 crate with `AllMiniLML6V2Q` (384-dimensional embeddings), recording the pinned cached Hugging Face revision `751bff37182d3f1213fa05d7196b954e230abad9` in candidate provenance. `preview-provenance cache-candidate-model` is the only command permitted to download model files, and its explicit cache directory remains authoritative even when `HF_HOME` is set; `map-candidates` loads the cached ONNX/tokenizer files through fastembed's user-defined local loader, has no hub download path, and refuses to run when the explicit cache is missing or incomplete. The cache command validates the model by opening it and removes/redownloads only this model repository if a corrupt cache hit is detected. A populated cache is about 23 MiB in the development measurement.

```sh
preview-provenance cache-candidate-model [--cache-dir <dir>]
preview-provenance map-candidates <artifact-bundle> <artifact-snapshot> <scan-bundle> <scan-snapshot> [--cache-dir <dir>] [--top <n>] [--out <path>] [--format bundle|summary]
preview-provenance check-mapping-proof <bundle> <snapshot> <object> [--finding <finding.json>]
preview-provenance record-candidate-decision <ledger.json> <bundle> <snapshot> <object> <source> --decision confirmed|rejected [--note <text>]
node tests/candidate-mapping-acceptance.mjs
```

`map-candidates` returns a draft bundle in the CLI envelope's `result` by default. Use `--out <path>` to write that bundle atomically in a form accepted by `validate`; with `--format summary`, `result` is only a compact candidate table without capture bytes. `check-mapping-proof` answers the candidate-proof question directly (exactly one provenance-bearing confirmed source edge plus optional digest-verified finding), and `record-candidate-decision` keeps accepted/rejected reviewer judgments in a structured local ledger without mutating the bundle. It copies scan module nodes, adds only `inferred` candidate edges, and records extractor, extractor version, model, ranker/ranker version, canonical input digest, normalized hybrid ranking score, and matched sketch/structural fields in `mappingCandidate` metadata. It does not execute or modify source files and never confirms a link. Fresh `scan` output uses `scan.extractor=typescript-parser-v2` and marks `scan.parse=partial` when tree-sitter reports a real parse error. An unescaped `&` that is the only JSX-text error is `scan.parse=jsx-text` and can still carry a declared symbol. Older `typescript-static-v1` scan bundles remain legacy candidate input.

Measured synthetic evidence is preserved in [precision/negative-case output](reviews/2026-11-26-local-candidate-ranker-measurement.json) and [machine-floor timing](reviews/2026-11-26-local-candidate-ranker-timing.json):

- precision@3 was **0.333 (2 correct suggestions / 6 returned suggestions)** on the small synthetic eight-module fixture; hit-rate@3 was **1.0 (2/2 objects)** because each measured object had its correct source in the top three;
- the correct same-label controls were ranked first, but the close alternatives stayed `unresolved`;
- a renamed correct source produced only `unresolved` or `stale` reviewer-visible candidates rather than a confident wrong mapping;
- a wrong-revision anchor was `stale`;
- impact traversal kept the candidate outside confirmed dependents;
- warm-cache model generation measured about **0.301 seconds median**, so local generation is unlikely to dominate the ten-minute budget on this small fixture.

These results do **not** establish real-project precision or fresh-reviewer minutes saved. The timing file is explicitly a machine floor, not a human timing study.

A directional dogfooding proof is recorded in [candidate-ranker real-project proof and Craft Anything comparison](reviews/2026-11-26-candidate-real-project-proof.md). In that exercise, the target was this repository's own web UI at a real pre-fix revision. The isolated AI reviewer proxy reached the correct module in **3m20s** and produced exactly one confirmed symptom-to-source edge plus a digest-validated finding. The correct module ranked **fourth** (score 0.177979), below a semantic false positive, so the exercise strengthens the case for compact candidate summaries and structural ranking signals rather than proving high precision. It does not close the human fresh-reviewer or independent real-project gates.

A follow-up reconstructed selector benchmark is recorded in [structural candidate ranking measurement](reviews/2026-11-26-structural-candidate-ranking.json). Using the same object wording and the real pre-fix `web/src` tree locally, the correct `module:views/finding.ts` moved from **rank 5 (score 0.186655)** to **rank 1 (score 0.400498)**; the known vocabulary-sharing false positive `module:views/assembly.ts` moved from **rank 4** to **rank 6** and no longer outranks the owner. This is a single reconstructed ranking benchmark, not generalized real-project precision and not a reviewer-timing result.

## 6. Extractor hardening and remaining provenance limitations

The parser-backed scan extractor (`typescript-parser-v2`) now uses tree-sitter TypeScript/TSX syntax rather than a whole-file text-state machine. This addresses the documented comment/regex/division/JSX lexical ambiguity for ranking facts: comments and regex contents do not create imports, controls, events, or serialization facts, and malformed source is marked `scan.parse=partial` instead of being treated as cleanly parsed. Scan metadata copied into artifact drafts follows an adapter-priority, all-or-none cache policy at the 50-entry `pluginData` cap. These facts remain candidate-ranking evidence only; they never confirm a link.

| Limitation | Current behavior | Risk | Resolution status |
| --- | --- | --- | --- |
| TypeScript/JSX lexical ambiguity | tree-sitter parses TypeScript or TSX by extension; parse-error files receive `scan.parse=partial`. | Residual grammar/version or partial-parse gaps can still omit or distort candidate facts. | **Addressed for the documented lexical failure modes**; partial-parse quality remains a conservative candidate limitation. |
| Render/dataflow provenance | JSX text nodes and markup-shaped template literals count as visible text. Plain quoted strings, including ordinary function string arguments, are excluded even when markup-shaped. | A markup-shaped template may never render, and a plain string that is rendered through dataflow can be missed. | **Partially addressed.** False positives from ordinary function arguments are removed, but render provenance needs a separate dataflow/evidence decision rather than more scanning heuristics. |
| `pluginData` entry cap conflict | Existing non-`scan.*` adapter metadata is preserved. Fresh scan metadata is copied only as a complete set when it fits within the 50-entry cap; otherwise all scan cache entries are omitted for that node. | Capacity-constrained nodes may not display scan facts, but they no longer display stale scan facts as fresh. Ranking still uses the scan bundle and candidate edge provenance, not the copied cache. | **Addressed.** No schema migration or adapter-metadata eviction is required. |

Human reviewer timing and independent real-project proof remain separate evidence gates.

## 7. Acceptance for this milestone

The milestone closes when the prototype demonstrates, on synthetic fixtures:

- **Precision, not volume.** Measure precision@3 of the candidate ranking against hand-confirmed mappings. The success metric is reviewer time saved and corrections needed — not the number of edges generated.
- **Negative cases stay negative.** Two same-label controls (the existing Review fixture), a renamed source file, and a wrong-revision anchor must surface as unresolved or stale, never as confident wrong mappings.
- **The trust boundary holds in output.** Every model-generated edge carries `inferred` plus extractor provenance; `review`, path queries, and impact traversal treat them exactly like today's unconfirmed scan output.
- **Timing signal for V1.** A first AI-proxy timing measurement exists (3m20s on one dogfooding case), but the milestone still needs unfamiliar human timing from selected capture/source input to a confirmed symptom-to-source link, with and without the ranker, before it can inform the ten-minute V1 budget as reviewer evidence. The measurement design is fixed in the [human reviewer timing protocol](human-timing-protocol.md).

## 8. Non-goals for the prototype

- No vector store, no graph database, no persistent memory across projects.
- No fine-tuning. If a small off-the-shelf model cannot produce useful candidates, that is a milestone finding, not a prompt to train one.
- No automatic confirmation, no bulk confirmation default.
- No vision-language model requirement in the first slice; text extracted from supplied structure is sufficient to test the ranking pattern.
