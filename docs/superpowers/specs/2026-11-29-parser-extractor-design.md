# Parser-backed TypeScript Extractor Design

Date: 2026-11-29
Status: approved by the user in the Devin session on 2026-11-29

## Intent and why

The candidate ranker depends on scan structural facts, but the current extractor is a conservative text-state machine. It cannot reliably distinguish TypeScript comments, division, regular expressions, JSX, and string-like markup. That noise affects candidate ranking quality even though it never confirms a link.

This milestone replaces the lexical heuristics with a parser-backed extractor so scan output is a more reliable candidate-generation input while preserving the non-invasive, inferred-only trust boundary.

## Goals

- Parse TypeScript, TSX, JavaScript, and JSX sources in-process with tree-sitter.
- Extract relative static imports, re-exports, dynamic imports, and `require` specifiers from syntax nodes rather than quote scanning.
- Extract visible UI tokens only from JSX text nodes and markup-shaped template literals; ordinary string arguments do not count as visible UI text.
- Extract form-control ownership from JSX elements and markup-shaped template literals, excluding hidden inputs and secret-shaped names.
- Extract event ownership from JSX event attributes, inline template handlers, direct `on*` assignments, `addEventListener`, and the existing `namedItem` variable association pattern.
- Extract serialization identifiers from syntax identifiers/properties rather than redacted text windows.
- Mark scan output as `scan.extractor=typescript-parser-v2`; record `scan.parse=partial` only when tree-sitter reports parse errors in a file.
- Keep every scan edge `inferred`; no parser output becomes confirmation, runtime evidence, or proof of execution.

## Non-goals and anti-goals

- No full TypeScript type resolution, cross-file symbol resolution, or dataflow proof.
- No automatic confirmation or bulk confirmation behavior.
- No target execution, instrumentation, source modification, or network access during scan.
- No pluginData 50-key policy decision in this milestone.
- No attempt to commit real project artifacts; tests remain synthetic.
- Failure to produce a perfect parse must not be hidden as a confirmed or verified result.

## Constraints

- Read only user-selected source files.
- Scan output must remain valid under the existing bundle schema and bounded single-line `pluginData` rules.
- Dependency additions are limited to the official MIT-licensed `tree-sitter` runtime and `tree-sitter-typescript` grammar crates.
- The CLI stays self-contained after build; it must not shell out to Node.js or require a target-project dependency.
- Existing scan bundles using `typescript-static-v1` remain readable as legacy candidate input.

## Approaches considered

| Approach | Trade-off | Decision |
| --- | --- | --- |
| tree-sitter TypeScript/TSX in-process | Accurate concrete syntax tree, lightweight enough for the Rust CLI, error-tolerant on partial source; grammar is not full type analysis | **Selected** |
| SWC Rust crates | Closer to compiler-grade TypeScript parsing, but a much heavier dependency/build surface for a small read-only extractor | Rejected for this slice |
| External Node.js parser invoked by CLI | Reuses the TypeScript ecosystem, but makes scan depend on runtime/project tooling and weakens portable CLI behavior | Rejected |
| More lexical heuristics | No new dependency, but cannot reliably solve the documented comment/regex/division/JSX ambiguity | Rejected |

## Builder decisions

- Grammar selection is by extension: `.ts`, `.mts`, and `.cts` use the TypeScript grammar; `.tsx`, `.jsx`, `.js`, `.mjs`, and `.cjs` use the TSX grammar so JSX-in-JavaScript remains visible.
- Tree-sitter parse errors are tolerated because scan is a draft generator. Facts are extracted from the partial tree, imports remain conservative, and the node records `scan.parse=partial` when the root has errors.
- Markup-shaped template literals retain support for the repository's current HTML-string authoring style. Plain quoted strings, especially function arguments, are not scanned as visible text.
- The extractor keeps the existing token normalization, secret-shaped-text suppression, bounded joins, and control/event descriptor formats so `candidates.rs` does not need a ranking contract change.
- Parse failure behavior is builder-chosen conservatively: if the parser cannot produce a tree at all, that file contributes no imports or structural facts but does not stop other files from scanning; `scan.parse=partial` records the uncertainty when a partial tree exists. The scan command itself still fails only for existing operational reasons such as no sources or unreadable files.

## Evidence required

- Focused negative tests prove commented controls, regexes, division expressions, and ordinary string arguments do not create false visible/control facts.
- Focused positive tests prove JSX conditional text, JSX controls/events, template-literal markup, namedItem event association, serialization identifiers, and all supported import shapes still extract.
- Existing scan output validation and candidate negative cases continue passing.
- Full verification: `cargo test --locked`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo build --locked`, `npm --prefix web test`, `npm --prefix web run build`, `node tests/cli-http-parity.mjs`, and `node tests/candidate-mapping-acceptance.mjs`.
