# TraceBlueprint

A local visual review workbench. Pick something you can see in a prototype or capture, follow its links to code and evidence, and hand off a finding someone else can reopen.

[![TraceBlueprint’s synthetic assembly prototype with the selected object and its runtime observations](docs/images/readme-prototype.webp)](docs/images/readme-prototype.webp)

<sub>Synthetic assembly demo. Imported captures are mapped, not executed.</sub>

## Follow an object

![Select a visible object, inspect it in 3D or 2D, then export a finding](docs/images/review-flow.svg)

| 3D context | 2D logic |
| :---: | :---: |
| [![3D graph focused on the assembly control](docs/images/readme-3d.webp)](docs/images/readme-3d.webp) | [![2D graph for the same selected assembly control](docs/images/readme-2d.webp)](docs/images/readme-2d.webp) |

<sub>Same snapshot, same object ID. Click an image to see the full capture.</sub>

## Read the evidence

![Composition, logic links, and run receipts are separate records with different evidence limits](docs/images/evidence-boundaries.svg)

A finding is tied to an object and snapshot. A source scan, transcript lead, or matching bundle digest does not prove which code ran. See the [CLI contract](reference/cli-contract.md), [agent imports](reference/agent-import.md), and [review skill](skills/preview-traceability/SKILL.md).

## Quick start

Requires Node.js 22.12+ and stable Rust.

```sh
npm --prefix web ci
npm --prefix web run build
cargo run --locked
```

Open the loopback URL printed by the server. Choose **Prototype → Auto-assemble**, switch **3D / 2D**, then open **Details → Finding**.

- [Browser-only demo and Codex Cloud verification](reference/cloud-preview.md): no Rust-backed queries or durable server storage.
- [Vision](docs/vision.md) · [Roadmap](docs/roadmap.md) · [Product requirements](docs/rpd.md)

<details>
<summary>Review another bundle or develop locally</summary>

```sh
cargo run --locked -- serve examples/captured-orders.bundle.json
cargo run --locked -- review examples/demo.bundle.json examples/demo.finding.json
npm --prefix web test
cargo test --locked
```

Mapping does not modify the reviewed project. Explicit annotation or confirmation actions can write to the workbench or the selected bundle. **Find path** currently checks one hop.

For a portable local build, build the web client, run `cargo build --release --locked`, then `scripts/package-portable.sh` in a compatible shell. The local package is not a signed release.

</details>

## Acknowledgments

TraceBlueprint uses [Vite](https://github.com/vitejs/vite), [Mermaid](https://github.com/mermaid-js/mermaid), [Three.js](https://github.com/mrdoob/three.js), and [Axum](https://github.com/tokio-rs/axum). The optional local candidate ranker uses [fastembed-rs](https://github.com/Anush008/fastembed-rs). Dependencies retain their respective licenses.

References, not bundled code or compatibility claims:

- **Canvas and navigation:** [Penpot](https://github.com/penpot/penpot), [FigCraft](https://github.com/storytold/figcraft), [JSON Canvas](https://github.com/obsidianmd/jsoncanvas), [xyflow](https://github.com/xyflow/xyflow), and [Obsidian Backlinks](https://obsidian.md/help/plugins/backlinks) for tools, portable layouts, and linked navigation.
- **Visual inspection:** [D3](https://github.com/d3/d3), [TouchDesigner](https://derivative.ca/UserGuide/Intro_to_TouchDesigner), [Graphify](https://github.com/Graphify-Labs/graphify), [Understand Anything](https://github.com/Egonex-AI/Understand-Anything), and [Archify](https://github.com/tt-a1i/archify) for exploring context and inspecting individual steps.
- **Mapping and evidence:** [Craft Anything](https://github.com/storytold/craft-anything), [Label Studio](https://github.com/HumanSignal/label-studio), [Annotorious](https://github.com/annotorious/annotorious), [ast-grep](https://github.com/ast-grep/ast-grep), [source-map](https://github.com/mozilla/source-map), and [W3C PROV](https://www.w3.org/TR/prov-primer/) for separating artifacts, annotations, source locations, and provenance. [Codex](https://github.com/openai/codex) and [OpenCode](https://github.com/anomalyco/opencode) inform the transcript import formats.

[MIT License](LICENSE) · [Security policy](SECURITY.md)
