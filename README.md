# TraceBlueprint

A local visual workbench for reviewing software. Start from something you can see, switch between 3D and 2D without losing the selected object, and trace it to the logic, design decisions, and evidence that are available.

TraceBlueprint is for the moment someone asks, “What changed here, and how do we know?” A reviewer can mark an object, compare revisions, and hand off a finding that another person or agent can reopen. The board keeps interface composition, implementation links, and evidence separate. A note or candidate link is not proof.

## Try it locally

Requires Node.js 22.12 or later and stable Rust.

```sh
npm --prefix web ci
npm --prefix web run build
cargo run --locked
```

Open the loopback URL printed by the server. For the bundled browser demo without Rust, run `npm --prefix web run dev` after installing the web dependencies. The browser-only demo does not provide Rust-backed queries or durable server storage.

1. Open the synthetic assembly demo and select **Auto-assemble** in v2. Open **Prototype** if the preview is collapsed.
2. Switch between **3D** and **2D**, then inspect the selected object. Look separately at the frontend composition, logic links, and supporting records.
3. Switch to v1 to see the earlier **Start Assembly** label. Log a finding on the object or download one to reopen with the CLI.

## Review an existing project

Serve a bundle you choose. The synthetic capture below demonstrates two controls with the same label that are distinguishable by context. The workbench does not execute the captured application.

```sh
cargo run --locked -- serve examples/captured-orders.bundle.json
```

To try a separate CLI handoff using the assembly demo and its matching finding:

```sh
cargo run --locked -- review examples/demo.bundle.json examples/demo.finding.json
```

Source scans and opt-in transcript imports produce leads to review. They do not prove that a function ran or that an agent caused a change. A matching bundle digest identifies the reviewed bytes, not the truth of the evidence. **Find path** currently checks one hop. Mapping does not modify the target project; explicitly saving a workbench annotation or confirming a link can write to local workbench data or the selected bundle.

[CLI contract](reference/cli-contract.md) · [Agent imports](reference/agent-import.md) · [Review skill](skills/preview-traceability/SKILL.md)

## Project direction

- [Vision](docs/vision.md): an object-centered review canvas for visible software behavior, beyond buttons.
- [Roadmap](docs/roadmap.md): what is next and the evidence required before v1.0.
- [Product requirements](docs/rpd.md): scope, identity, evidence, and the non-invasive boundary.

The current demo and examples are synthetic. They do not contain real project captures or conversations. The roadmap describes planned work, not shipped features.

## Develop

The web client is in `web/`, the Rust/Axum server and CLI are in `src/`, and synthetic bundles are in `examples/`.

```sh
npm --prefix web test
cargo test --locked
```

For a local portable build, first build the web client, then run `cargo build --release --locked` and `scripts/package-portable.sh` from a shell that supports the script. The output contains the `preview-provenance` executable, compiled web assets, and the bundled demo. A local package is not a signed release.

## Acknowledgments

TraceBlueprint uses [Vite](https://github.com/vitejs/vite), [Mermaid](https://github.com/mermaid-js/mermaid), [Three.js](https://github.com/mrdoob/three.js), and [Axum](https://github.com/tokio-rs/axum). The optional local candidate ranker uses [fastembed-rs](https://github.com/Anush008/fastembed-rs). Dependencies retain their respective licenses.

References, not bundled code or compatibility claims:

- **Canvas and navigation:** [Penpot](https://github.com/penpot/penpot), [FigCraft](https://github.com/storytold/figcraft), [JSON Canvas](https://github.com/obsidianmd/jsoncanvas), [xyflow](https://github.com/xyflow/xyflow), and [Obsidian Backlinks](https://obsidian.md/help/plugins/backlinks) for tools, portable layouts, and linked navigation.
- **Visual inspection:** [D3](https://github.com/d3/d3), [TouchDesigner](https://derivative.ca/UserGuide/Intro_to_TouchDesigner), [Graphify](https://github.com/Graphify-Labs/graphify), [Understand Anything](https://github.com/Egonex-AI/Understand-Anything), and [Archify](https://github.com/tt-a1i/archify) for exploring context and inspecting individual steps.
- **Mapping and evidence:** [Craft Anything](https://github.com/storytold/craft-anything), [Label Studio](https://github.com/HumanSignal/label-studio), [Annotorious](https://github.com/annotorious/annotorious), [ast-grep](https://github.com/ast-grep/ast-grep), [source-map](https://github.com/mozilla/source-map), and [W3C PROV](https://www.w3.org/TR/prov-primer/) for separating artifacts, annotations, source locations, and provenance. [Codex](https://github.com/openai/codex) and [OpenCode](https://github.com/anomalyco/opencode) inform the transcript import formats.

[MIT License](LICENSE) · [Security policy](SECURITY.md)
