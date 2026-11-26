# Product Requirements and Decision History

This is an English synthesis of the product discussions, not a transcript. It records agreed requirements, the current prototype, and proposals that still need a decision or test. See the [RPD](rpd.md) for current scope, acceptance gates, and the optional hook policy. Follow the linked contracts for exact behavior. The implementation baseline for this summary is [`a0f42d2`](https://github.com/annrey/Preview-Traceability/commit/a0f42d26f676c9959c651c73b231957fea05844d).

## Product goal

A designer or developer should be able to point at something they can see in an app, website, game, or prototype, flag what appears wrong, and follow the available evidence to its rules, implementation, and development history. Someone who does not read code should be able to start from the interface. Codex and other authorized review agents should be able to start from the same finding or a structured project query and inspect the same object and evidence.

Support two starting points: **try a new feature** and **inspect a selected artifact from an existing project**. Also support both directions of inquiry: **what is behind this object?** and **which objects are linked to this change?** A whole-project map helps people and agents orient themselves, but it should not replace the product preview as the starting point for a concrete problem.

## How the direction evolved

| Discussion | Decision and rationale |
| --- | --- |
| Preview a design, then reveal where it came from | Keep the preview visible and let the reviewer reveal the logic and provenance behind an object. An HTML prototype, screenshot, or Mermaid diagram can be an entry point; 2D and 3D show the same underlying relationships. |
| Make it useful for Codex and other agents | A finding should identify what the reviewer saw, where they saw it, and which evidence is actually available. Use a structured CLI and narrow opt-in Skill/Agent contracts, not an automatic agent launcher. Codex is the primary workflow; OpenCode is a second integration target. |
| Read an entire project, not just one change | Use a classified, searchable graph with stable IDs and typed edges. Human-facing search and agent-facing queries share a contract. Show direct backlinks separately from structural dependents and development evidence. |
| Work from a visual canvas | Take the canvas and bottom tool dock as interaction references. Give the preview room; reveal object details and graph context on demand. Preserve the selection when switching views when that object still exists. |
| Review existing work without touching it | Map only user-selected artifacts or exports. Keep mappings and findings outside the reviewed project. Prefer explicit object keys and confirmed mappings. Geometry, labels, and static syntax can locate or suggest; they do not independently prove execution or authorship. |
| Distinguish two controls with the same visible label | Preserve the original pixels, label, and ID. Add a reviewer-facing purpose such as **Queue draft** or **Open ready order**. Use that context in discovery and findings without making it a new identity or an automatic match. |
| Build mapping with local small models | Adopt the cognee pattern of small-model candidate generation inside a deterministic trust boundary: local extraction and embedding ranking propose candidates, ambiguous endpoints stay unresolved, and no model output is ever auto-confirmed. Borrow the pattern, not the Python platform. See [local-model-candidate-mapping](local-model-candidate-mapping.md); accepted as the current milestone direction on 2026-11-26. |

## Agreed product requirements

- **Preview and navigation.** Show the selected version and let a reviewer move from the visible object to a plain-language description, rules, dependencies, and any recorded source or development evidence. Make the same object reachable through the project map, either graph view, and the CLI where supported. The 3D view must not be the only way to reach information.
- **Findings and repair handoff.** Select or mark an object, describe the issue, and export a structured finding. Anchor it to the version and object, not to a label or a screen position alone. A reviewer or agent should be able to tell a valid anchor with no direct evidence from an anchor that failed to resolve.
- **Traceability.** Keep design requests, decisions, approvals, recorded actions, artifact changes, and observed runtime behavior distinct. Link back to a specific session, action, or tool record only when an explicit record supports it. Record unknowns instead of inventing associations. A structural path is not a runtime trace, and either can exist without proving causation.
- **Modular contracts.** Use Rust for deterministic validation, lookup, and structured results. Keep the browser responsible for presentation and review controls. Adapters should normalize platform-specific artifacts to the common, versioned model; the Skill and Agent should specify inputs, outputs, and failure behavior concisely rather than duplicating the implementation.
- **Privacy and safety.** By default, do not instrument or modify the target. Never use the review workflow to attach a debugger, execute imported HTML, crawl session storage, or ingest hidden reasoning. Any future temporary hook is a separate opt-in exception under the [RPD hook contract](rpd.md#optional-hook-contract). Use only explicitly selected inputs. Real cloud or local test materials stay local and are not pushed to GitHub. Use synthetic fixtures in the repo, write repo content in English, and distinguish direct dependencies from design references in the [README acknowledgments](../README.md#acknowledgments).

## What exists now

| Area | Current prototype | Not implied |
| --- | --- | --- |
| Review a new feature | The built-in synthetic assembly runs locally. The canvas offers **Use**, **Select**, and **Mark** when appropriate. | A fresh demo run is not a replay of a previously reported run. |
| Review an existing artifact | An explicitly supplied bundle opens read-only. The synthetic order screenshot has two partially overlapping **Review** hotspots with distinct context labels and explicit IDs; a hit in the shared band offers both qualified candidates before anything is selected or marked. | The viewer does not run the target or discover source mappings automatically. |
| Understand the project | HTML/capture, Mermaid, Three.js, and accessible text expose the same snapshot model. Browser project search and CLI `index` share the Rust index. Explicit incoming/outgoing links and bounded structural reverse traversal are distinct queries. | It is not a general scanner for arbitrary codebases or game scenes. Search context is not new evidence. |
| Send a finding to an agent | Export finding JSON locally or save it in the workbench store. Rust `review` resolves the selected bundle/snapshot/object and returns direct record links or an evidence gap. Byte-bound findings can be reopened against archived original bundle bytes. The opt-in Skill and role describe the review workflow. | No original-run replay, verification of the finding's claims, or automatic Codex/OpenCode ingestion. |

The synthetic Review split has command/API coverage and unit coverage of capture parsing (`readCapture`/`hotspotPercent`); the frontend tests do not simulate the DOM. The real-browser checks below have now passed on a same-machine run of the [capture fixture](mapping-contract.md#captured-screenshot-first-supported-locator); an earlier session's managed browser could not reach the loopback address, which was an environment limitation, not a visual pass or a product failure.

## Next validation and proposals

1. **Verify the canvas in a real browser — verified.** Each Review hotspot selects its intended object and implementation reference; the overlay still aligns in a narrowed window; Tab/Enter keyboard selection, Mark, and pin counts work; project search does not silently switch the selected object.
2. **Handle overlapping hotspots explicitly.** Proposed regression: a shared point offers both qualified targets and changes neither the selected object nor the mark until a choice is made. A single hit keeps its direct action. Reverse fixture order, resize the frame, and retry in both Select and Mark.
3. **Strengthen mapping and finding readback.** Start with exact IDs and supplied structure, return ambiguous/unresolved candidates explicitly, and evaluate static source parsing only on selected files. The exact-bundle digest is implemented: findings bind to the original bundle bytes, the workbench store archives those bytes, and reopening reports original availability separately. A matching digest is an integrity check, not authentication. The ambiguous overlap ready-choice browser-to-Rust and archived-after-restart readback is verified at main `952ea0e` ([Browser receipt](https://github.com/annrey/Preview-Traceability/pull/36#issuecomment-7159324632)). Remaining: unresolved candidate readback and original-run distinction.
4. **Prove one authorized integration.** Start with a user-selected, local Codex or OpenCode export, linking minimal visible evidence from one development action to one observed artifact change. Leave unsupported fields unknown. Evaluate further adapters for app, web, and game artifacts after one complete review works end to end.

## Detailed contracts

- [Product specification](product-spec.md) and [review workflow](review-workflow.md)
- [Canvas workbench](canvas-workbench.md), [classified logic graph](classified-graph.md), and [project index](project-index.md)
- [Non-invasive mapping](mapping-contract.md)
- [Rust, Skill, and Agent boundaries](agent-contract.md) and [proposed Codex/OpenCode integration](agent-integration.md)
