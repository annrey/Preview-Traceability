# Preview-Traceability

Une planche de revue en 3D. On y sélectionne un objet, et le même identifiant reste quand on passe en 2D.

Determine why it is here, when it was modified, and the basis for that change. The board opens in **3D**. **2D** is the flat reading of that same object. Frontend composition and backend logic stay in separate groups. A note is not a confirmed code link.

La première démo est un prototype synthétique d'assemblage. Pas de vraies conversations, pas de journaux externes, pas d'identifiants, pas de données personnelles.

## Features · Fonctions

- **3D d'abord, 2D à côté.** The opening view is 3D Space. The product prototype starts folded so the spheres stay reachable; expand it from its header. The **3D / 2D** switch keeps the snapshot and the object id. Design, Prototype, and Inspect are modes of that board. 3D Context, Flow, and Project Map stay under More.
- **Liste à gauche, même sélection.** Frontend and Backend logic are two groups. Choosing a row selects that object and brings it into the current drawing. Clicking the drawing selects the same row.
- **Inspect en deux groupes.** Frontend shows composition only when spacing, color, or assets were recorded. Backend logic shows links, whether each link is confirmed, and source anchors. An inferred link is not a measured layout.
- **Notes qui restent.** Mark leaves a note on the preview. It is kept in the browser and, when the Rust server is running, in `~/.preview-traceability/board.json`. The viewpoint link can carry that note. Opening it adopts the text only when that object has no saved note. A missing id does not receive it. Checking an annotation task means it was handled. That check does not confirm a code link.
- **Survol.** Hover on the preview, the logic map, or a 3D sprite names a stored `codeLinks` or `source` label. If neither is recorded, the tip says no source anchor is recorded. The tip does not open a file, select the object, or confirm a link.
- **Un objet, une lecture.** The reading beside the view names the object, its direct dependency, and its records. A further hop is not written as a direct link. Unconfirmed links are labeled.
- **Focus, Expand, Back.** A click only selects. Focus frames or flies to the object. Expand recenters the neighborhood. Back restores the previous frame.
- **Viewpoint.** The finding tab shows a link with `snapshot`, `object`, `mode`, and the saved note when one exists. A missing id is reported and is not attached to a nearby object. The note on that link is not a confirmed link.

## Utilisation · How to use

1. Ouvrir le tableau. It opens on 3D. Select a sphere or a control on the prototype. The left list and Details follow that id.
2. Passer en **2D**. The three columns show the same object. **Focus** cadre la carte. **Back** revient au plan large. **Expand** recentre le voisinage.
3. Lire **Inspect**. Frontend et Backend logic sont séparés. An unconfirmed link stays unconfirmed.
4. **Mark** un objet et écrire une note. Recharger la page: la note est encore dans Annotation tasks. Cocher la tâche ne crée pas de lien de code confirmé.
5. Copier le lien Viewpoint et le rouvrir. Le même snapshot, le même objet, le même mode et la note reviennent. Si l'id n'existe pas, la page le dit, et la note n'est pas posée sur un autre objet.
6. **Prototype** montre la planche du produit. **Design** revient au graphe 3D ou 2D déjà choisi.

## Run locally · Lancer en local

Requires Node.js 22.12+ or a supported newer LTS release, and stable Rust.

```sh
npm --prefix web ci
npm --prefix web run build
cargo run --locked
```

Open the address printed in the terminal. The Rust server listens on loopback and serves the built frontend and `GET /api/bundle`. For the bundled demo without Rust, use `npm --prefix web run dev`. Notes then stay in the browser only. With the Rust server they also stay in `~/.preview-traceability/board.json`.

## Build a local portable package

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --release --locked
scripts/package-portable.sh
```

The script prints a `target/portable/preview-provenance-<version>-<platform>` directory. Copy that directory outside the checkout and run its `preview-provenance` binary; it expects `web/dist` and `examples/demo.bundle.json` beside the executable and fails closed if the frontend assets are missing. This is a local portable package, not yet a signed or tagged release.

## Try the trace

1. En v2, utiliser **Auto-assemble**, puis sélectionner le bouton. The reading names its direct links. Unconfirmed links stay labeled as unconfirmed.
2. Ouvrir **Revision Record** pour voir quels objets il touche.
3. Resélectionner le bouton et passer à v1. The stable object id keeps the selection. The earlier label reads **Start Assembly**.
4. Sélectionner **Assembly Workbench**. The viewer reports a declared evidence gap. It does not fill in missing facts.
5. Basculer **2D**, puis revenir en **3D**. The same id is still selected.

## Repository layout

- `web/`: TypeScript, Vite, Mermaid, and Three.js frontend.
- `src/`: Rust/Axum bundle validation and HTTP server.
- `examples/demo.bundle.json`: two synthetic design snapshots linked by stable object IDs.
- [Where the review path still differs from Penpot](docs/penpot-gap.md)
- [RPD: product scope, acceptance gates, and optional hook policy](docs/rpd.md)
- [Product requirements and decision history](docs/requirements-and-decisions.md)
- [Product specification](docs/product-spec.md)
- [Canvas workbench and roadmap](docs/canvas-workbench.md)
- [Non-invasive mapping plan](docs/mapping-contract.md)
- [Local small-model candidate mapping](docs/local-model-candidate-mapping.md)
- [Agent integration proposal](docs/agent-integration.md)

The canonical bundle `schemaVersion` is release semver `"1.0.0"`; legacy integer `schemaVersion: 1` remains readable and `migrate` rewrites it to the canonical spelling without semantic changes. The bundle groups nodes and edges by design snapshot. IDs persist across revisions; snapshot and node IDs must be nonblank and at most 128 Unicode characters, and edge endpoints must exist within the same snapshot. Optional node `description` and `content` fields must be strings or null. Nodes may also carry controlled channels — `pluginData` (namespaced adapter key/value pairs) and `codeLinks` (structured `path`/`symbol` source anchors) — shown in the Inspector but never echoed into review output or findings; edges may carry an `inferred` origin flag plus a `confirmation` lifecycle (`confirmed`/`unresolved`/`stale`). The server validates structure, not the truth of the evidence. Local one-shot agent transcripts are imported with `preview-provenance import codex|opencode|claudecode|devin` (see [agent integration](docs/agent-integration.md)); live ingestion is not implemented.

## Sample bundles

Every sample is synthetic: no real conversations, credentials, logs, or app code.

| File | What it demonstrates |
|---|---|
| `examples/demo.bundle.json` | The built-in demo — two snapshots (v1/v2) of the auto-assembly prototype linked by stable object IDs, with decisions, evidence, and the only runnable synthetic assembly (**Use** tool, v2). |
| `examples/ground-gap.bundle.json` | A synthetic landing gap. No run receipt. The reading says the cause is unknown, and the ground link stays unconfirmed. |
| `examples/existing.bundle.json` | Reviewing an existing project: one order-review snapshot with a declared `missing` evidence gap, inspected without executing the original app. |
| `examples/captured-orders.bundle.json` + `examples/captured-orders.logic.mjs` | A captured PNG frame whose two same-label **Review** hotspots are disambiguated by `contextLabel`; the `.mjs` file is the implementation the service nodes cite and is never loaded. |
| `examples/demo.finding.json` | A finding export anchored to `v2` / `target:cta`; hand it to `review` to resolve the anchor. |
| `examples/candidate-mapping-src/` + `examples/candidate-mapping.expected.json` | Synthetic source files and hand-confirmed expectations for the local candidate-ranker acceptance test. |

```sh
cargo run --locked -- serve examples/existing.bundle.json          # browse read-only
cargo run --locked -- validate examples/captured-orders.bundle.json
cargo run --locked -- index examples/demo.bundle.json v2 assembly  # query the index
cargo run --locked -- review examples/demo.bundle.json examples/demo.finding.json
cargo run --locked -- sync examples/candidate-mapping-src /tmp/project.bundle.json
cargo run --locked -- pack /tmp/project.bundle.json /tmp/project-packet
```

`sync` creates the named bundle on the first scan of a project and appends the next snapshot after that. The result lists added and removed objects and edges. A confirmed edge is copied only when the same endpoints and type are still present. A removed edge stays in the earlier snapshot and is not attached to a different object. `pack` writes `bundle.json` and `agent-packet.json` for an AI tool. Inferred edges in that packet are not confirmed, and the packet does not run the project.

## Acknowledgments

**Direct dependencies.** Thanks to [Vite](https://github.com/vitejs/vite), [Mermaid](https://github.com/mermaid-js/mermaid), [Three.js](https://github.com/mrdoob/three.js), and [Axum](https://github.com/tokio-rs/axum), all MIT-licensed, for the frontend toolchain, diagrams, 3D rendering, and Rust HTTP routing. [fastembed-rs](https://github.com/Anush008/fastembed-rs) is Apache-2.0-licensed and supplies the optional local candidate-embedding runtime. Cargo and npm lockfiles identify the resolved dependency versions; dependencies retain their own licenses.

**MIT-licensed design and integration references.** [JSON Canvas](https://github.com/obsidianmd/jsoncanvas) informed the proposal to keep diagrams portable and relationships explicit. [xyflow](https://github.com/xyflow/xyflow) is a reference for the proposed 2D review interaction: selectable nodes, directional edges, and focused navigation without a 3D camera. [OpenCode](https://github.com/anomalyco/opencode) provides a documented session-export and event-stream reference for the proposed adapter. [Understand Anything](https://github.com/Egonex-AI/Understand-Anything) informed the roadmap for layered codebase exploration and change-impact overlays. [Craft Anything](https://github.com/storytold/craft-anything) (MIT or Apache-2.0) informed the proposed separation of working prototypes, captured evidence, and verification checks. These are references, not bundled code or claims of format compatibility.

**Other references.** [Label Studio](https://github.com/HumanSignal/label-studio) informed image-relative hotspots; [Annotorious](https://github.com/annotorious/annotorious), [ast-grep](https://github.com/ast-grep/ast-grep), and [Mozilla source-map](https://github.com/mozilla/source-map) are design references for annotation and code mapping. [Obsidian Backlinks](https://obsidian.md/help/plugins/backlinks) inspired the separate incoming and outgoing link views. [Graphify](https://github.com/Graphify-Labs/graphify) informed the shared project-query workflow; it is not a dependency or an import format. [FigCraft](https://github.com/storytold/figcraft) (MIT OR Apache-2.0) informed the canvas proposal and shared command boundary; its canvas, tool modes, and document/command model are discussed in [design references](docs/design-references.md), including how its `pluginData`, `devStatus`, and `codeConnect` channels map onto our `pluginData`, `confirmation`, and `codeLinks` fields. It is a reference, not a dependency. [Archify](https://github.com/tt-a1i/archify) is a product reference for interactive diagrams and change walkthroughs. Its [current notice](https://github.com/tt-a1i/archify/blob/main/NOTICE) distinguishes its Apache-2.0 distribution from earlier MIT grants and separately licensed components. [Codex](https://github.com/openai/codex) is an Apache-2.0 integration reference. [W3C PROV](https://www.w3.org/TR/prov-primer/) informed the distinction between artifacts, activities, and actors. No code from these references was copied into this project.

This workbench does not automatically collect agent sessions, execute imported pages, or publish local project data.

## Classified logic graph

Use the 2D Logic Map or the 3D Space to inspect the same selected object across interface, logic, and development layers. Dependencies and evidence use separate relationship types. The sample includes a component, service, data, and a synthetic action linked to its session and agent. It does not scan a real app or agent history.

See [the graph contract and walkthrough](docs/classified-graph.md).

## Project map

For a bounded one-hop query, select an object in 3D Space, choose a destination and use **Find path**. The panel displays the declared `calls` edge and any provided sources or evidence gaps; the same result highlights the matching typed edge and stable node IDs in Space and 2D Logic. This requires the Rust server. A declaration does not verify source authenticity or causality. The query distinguishes a missing path from an unconfirmed-only edge (inferred, unresolved, or stale) and never confirms the latter. It does not search multiple hops.

The same query is available to an agent via `GET /api/path?snapshot=<id>&from=<id>&to=<id>` or `cargo run --locked -- path examples/captured-orders.bundle.json captured-orders-v1 target:review-draft service:review-draft`. Both use the same Rust function. `node tests/cli-http-parity.mjs` checks their JSON equivalence after `cargo build --locked` by unwrapping the CLI envelope — the same script also pins `impact` and `index` output plus the shared traversal/locator rules against `examples/parity.bundle.json`. `node tests/candidate-mapping-acceptance.mjs` measures the synthetic candidate-ranker precision and negative cases after the same build.

Browse the selected snapshot in **Project Map** or query it with `cargo run --locked -- index <bundle.json> <snapshot-id> [query]`. Both use the same Rust index. A search result opens the same object you can select from the preview or graph. The built-in v2 demo includes manually mapped implementation locations. Use **Find dependents** or the `impact` command to trace potential structural dependents without conflating them with development evidence. See the [project index contract](docs/project-index.md).

## Review new and existing software

- **New feature:** use the built-in auto-assembly prototype, then open Inspect Logic to explain the observed result.
- **Existing project:** serve a user-selected bundle to review mapped objects and evidence without executing the original app. Try the synthetic [captured-orders bundle](examples/captured-orders.bundle.json) to inspect two same-label controls with distinct review context and explicitly mapped image hotspots. To keep a TypeScript or JavaScript tree in one local bundle, save the first `scan` and append the next pass with `scan <source-dir> <new-snapshot-id> --into <bundle.json>`. A confirmed edge is copied only when the same endpoints and type are still present. The earlier snapshot is not rewritten, a new edge stays unconfirmed, and a finding stays bound to the bundle bytes it was saved against. While `serve <bundle.json>` is open, an unconfirmed link can be confirmed from its row. That writes the same file. The built-in demo has no such button.
- **CLI:** all command output uses the versioned JSON envelope in [the CLI contract](docs/cli-contract.md); use `validate <bundle.json> [--source-root <dir>] [--source-revision <rev>]` (reports schema status and unchecked/resolved/stale/missing/invalid source-reference coverage), `migrate <input-bundle.json> <output-bundle.json>` (rewrites a legacy integer-1 bundle to canonical semver without overwriting), `inspect <bundle.json> <version-id> <object-id>`, `scan <source-dir> [snapshot-id] [--into <bundle.json>]` (drafts unconfirmed candidates from a TS/JS tree, or appends the next snapshot to an existing bundle), `cache-candidate-model` then `map-candidates` (ranks unconfirmed artifact-to-source candidates with a cached local embedding model; generation is offline; `--out` plus `--format summary` separates the full draft bundle from a compact candidate table), `confirm <bundle.json> <snapshot-id> (<from-id> <to-id> [--type <type>] | --all)` (promotes unconfirmed links to confirmed), `check-mapping-proof` (verifies exactly one provenance-bearing confirmed symptom-to-source candidate and optional digest-bound finding), `record-candidate-decision` (appends accepted/rejected candidate judgments to a local structured ledger without mutating the bundle), or `serve [bundle.json]` after `cargo run --locked --`.
- **Agent workflow:** use the [opt-in review skill](skills/preview-traceability/SKILL.md) and [review guide](docs/review-workflow.md) with a selected bundle. They do not launch an agent or scan session directories.

Only the built-in demo can run the synthetic assembly. An explicitly supplied bundle is read-only, even if it uses the same snapshot and object IDs. The CLI imports user-selected agent exports.

## Findings and repair handoff

Use **Log a finding** on a selected object or runtime candidate. Download the finding JSON for handoff or choose **Save to workbench** for local readback after restart. Run `cargo run --locked -- review <bundle.json> <finding.json>` to resolve the reported snapshot and object. The CLI checks the bundle digest when supplied and reports confirmed and unconfirmed record links separately. Finding v1 can name a run and candidate. Their observations live in the browser until reset or reload. [Handoff walkthrough](docs/review-workflow.md#export-a-finding-for-codex) · [Proposed authoring receipt](docs/original-run-receipt-design.md)

## Agent boundaries

Rust validates inputs and reports what was linked. The Skill tells Codex or OpenCode how to review, and the Agent judges what the evidence supports. See [Rust, Skill, and Agent](docs/agent-contract.md) for the result contract.

```mermaid
flowchart LR
    bundle["bundle.json · snapshots, nodes, edges, captures"] --> server["Rust server · validates, indexes, serves"]
    server --> web["Canvas · 3D / 2D, Design / Prototype / Inspect"]
    web --> finding["finding.json · anchored report"]
    finding --> review["review CLI · resolves anchor + linked record IDs"]
    review --> agent["Codex / OpenCode · judges the evidence"]
```

## Tests

```sh
npm --prefix web test
cargo test --locked
```

`web/test/*.test.mjs` covers assembly legality and read-only imports, canvas tool intents and link direction, capture/hotspot validation, finding export fields, graph traversal and the neighborhood slice, the impact and index API contracts, and 3D scene layout (Z-plane order, dense packing, multi-edge lanes, self-loop routing). The Rust suite covers bundle validation and the index/impact paths.
