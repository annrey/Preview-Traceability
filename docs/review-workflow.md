# Reviewing New and Existing Software

Preview-Traceability serves two entry points that share a graph and evidence model. It is designed primarily for developers reviewing work done with Codex; the CLI is provider-agnostic.

## New: use the feature first

Start the server without a bundle path and run the built-in Auto-assemble prototype in v2. One attempt overlaps the core and is rejected; a valid placement actually updates the board. Open Inspect Logic to see the resulting runtime observations and the separate development graph. Return to the prototype without starting the run again. The built-in behavior is synthetic and does not prove a historical Codex action.

A review finding about a runtime candidate should be anchored to the snapshot, stable object ID, run ID, and candidate ID. A button ID alone cannot identify a particular placement attempt. The viewer does not yet persist review annotations across reloads or versions.

## Existing: start from a selected bundle

Serve the included order-review bundle to exercise the same graph with a different project. Explicitly supplied bundles are always read-only, even if they match the built-in demo. This example is manually mapped; it does not import a website or repository automatically:

```sh
cargo run --locked -- validate examples/existing.bundle.json
cargo run --locked -- inspect examples/existing.bundle.json review-snapshot target:review-order
cargo run --locked -- serve examples/existing.bundle.json
```

The required starting point for an existing project is an authorized artifact and an explicit stable object mapping. Code relationships can be read from a separately supplied graph in a future adapter. They must remain separate from any observed or claimed development history.

## Give an agent a narrow task

The [Preview Traceability skill](../skills/preview-traceability/SKILL.md) supplies one reusable review procedure. Installation is optional: a developer can point Codex or OpenCode at the skill file and the chosen bundle as part of an explicit review.

An example review brief:

> Inspect the Review Order object in the provided snapshot. Report the direct dependency, the available evidence, and what is still unknown. Do not start a new agent, modify the project, or collect any other logs.

CLI validation and inspection are available now. Automatic session import, a resident agent, and invoking an agent from the browser remain out of scope. See the [adapter proposal](agent-integration.md).

## Export a finding for Codex

Select an object, then optionally attach the current run and a candidate. Open **Log a finding**, enter the reproduction steps and expected and actual behavior, and explicitly **Download finding JSON**. The finding contains only the text you enter and the selected version, object, and optional run/candidate IDs. Before sharing, review what you typed. The browser does not upload the file or include the bundle or source excerpts. Drafts are session-local and may be lost on reload.

```sh
cargo run --locked -- review examples/demo.bundle.json examples/demo.finding.json
```

For a real review, replace both paths with the chosen local bundle and downloaded finding. If the anchor resolves, the CLI reports `directLinksFound` or `noDirectLinks` and lists direct graph edges and record IDs. A nonzero exit produces no report. It does not authenticate the reported run/candidate, independently verify the text, identify a root cause, or launch an agent.

Exported findings bind the exact bundle bytes: the server hashes the raw bundle once and ships the digest as the `x-bundle-sha256` header on `/api/bundle`, the viewer stores it in `anchor.bundleSha256` (falling back to a browser-computed hash only where the header is absent, e.g. standalone Vite dev, and warning when no digest is available at all), and `review` refuses a bundle whose bytes differ, even by one byte — identical snapshot and object IDs in a substituted bundle produce no report. Findings without the field — exported before this check or by a tool that does not record it — still resolve, but the report marks them `bundleVerification: "legacyUnverified"` because the bundle cannot be confirmed as the original. Records reachable only through unconfirmed links — importer-asserted (`inferred`) edges without a confirmation, or edges whose `confirmation.state` is `unresolved` or `stale` — are listed separately as `unconfirmedRecordIds` instead of counted as direct links; an explicit `confirmed` state overrides `inferred`. Adapter channels on nodes (`pluginData`, `codeLinks`) are never echoed into the report.
