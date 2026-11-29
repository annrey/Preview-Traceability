# Parser-backed Extractor v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the scan command's lexical TypeScript/JSX extraction heuristics with a tree-sitter-backed extractor that produces more accurate candidate-ranking facts without changing the inferred-only trust boundary.

**Architecture:** Parse each selected source file in-process with the TypeScript or TSX tree-sitter grammar, extract imports and structural facts from syntax nodes, retain the existing bounded scan `pluginData` contract, and keep all scan edges inferred. Template literals remain supported only when their contents are markup-shaped; ordinary quoted strings are not visible UI text.

**Tech Stack:** Rust, tree-sitter, tree-sitter-typescript, serde_json, Node.js acceptance scripts, synthetic TypeScript/TSX fixtures.

**Spec:** [Parser-backed TypeScript Extractor Design](../specs/2026-11-29-parser-extractor-design.md), [local-model-candidate-mapping](../../local-model-candidate-mapping.md), and [mapping-contract](../../mapping-contract.md).

## Global Constraints

- Preserve the non-invasive boundary: read only user-selected source files; never execute, instrument, or modify the target.
- Parser output is candidate-ranking input only, never automatic confirmation or runtime evidence.
- Do not commit real project artifacts; committed tests use synthetic material.
- `pluginData` keys must be namespaced and values bounded single-line text under the existing schema rules.
- Every generated scan edge remains `inferred`.
- Use only `tree-sitter` and official `tree-sitter-typescript` as new parser dependencies.
- The exact scan extractor value becomes `typescript-parser-v2`.

## Review Focus

- Regexes, comments, division operators, and URLs must not be mistaken for comments or markup; tests pin live controls beside those constructs.
- Ordinary quoted string arguments must not become visible-text ownership evidence even when they contain markup-shaped text.
- JSX expression children must not hide following JSX text or nested conditional markup.
- Secret-shaped control names or visible text must not leak into scan facts.
- Parse-error files must not silently look like cleanly parsed files; `scan.parse=partial` marks partial extraction.

---

### Task 1: Parser-backed import extraction

**Files:**
- Modify: `Cargo.toml`
- Modify: `Cargo.lock`
- Modify: `src/scan.rs`

**Interfaces:**
- Produces: `import_specifiers(text: &str) -> Vec<String>` keeps its public signature but returns only syntactic relative import/re-export/dynamic-import/require specifiers.
- Produces: internal `ParsedSource` or equivalent AST wrapper used by later tasks.

- [ ] **Step 1: Write failing import tests**

Add scan unit assertions covering:

```rust
let specs = import_specifiers(r#"
import alpha from './alpha';
export { omega } from './omega';
const gamma = require('./gamma');
const delta = import('./delta');
// import hidden from './hidden';
const pattern = /[/*]/;
const ratio = width / 2;
const url = 'https://example.test/x';
"#);
assert_eq!(specs, vec!["./alpha", "./omega", "./gamma", "./delta"]);
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked scan::tests:: -- --nocapture`
Expected: FAIL or dependency compile failure because parser-backed import extraction does not exist yet.

- [ ] **Step 3: Add parser dependencies and implement import extraction**

Add `tree-sitter = "0.27.2"` and `tree-sitter-typescript = "0.23.2"` to `Cargo.toml`. In `src/scan.rs`, select `LANGUAGE_TYPESCRIPT` for `.ts/.mts/.cts` and `LANGUAGE_TSX` for `.tsx/.jsx/.js/.mjs/.cjs`. Because `import_specifiers` currently receives only text, implement the initial version with the TSX grammar unless the internal file-aware scan path passes the extension. Extract `source` strings from `import_statement` and `export_statement`, plus first static string arguments to `import()` and `require()`; keep only `./` or `../` specifiers.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --locked scan::tests:: -- --nocapture`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Cargo.toml Cargo.lock src/scan.rs
git commit -m "parse scan imports with tree-sitter"
```

### Task 2: Parser-backed visible text and control extraction

**Files:**
- Modify: `src/scan.rs`

**Interfaces:**
- Consumes: parser infrastructure from Task 1.
- Produces: `StructuralFacts.visible_tokens` and `StructuralFacts.controls` with the same token/descriptor formats as today.

- [ ] **Step 1: Write failing structural tests**

Add scan unit tests proving:

```rust
// Ordinary function string arguments are not visible UI text.
let facts = structural_facts(r#"const fixed = replace('<span>Should not count</span>', x);"#);
assert!(!facts.visible_tokens.contains("should"));

// JSX visible text and controls still count.
let facts = structural_facts(r#"const view = <div>{ready && <span>Original runtime reference</span>}<select name="run" onChange={save}/></div>;"#);
assert!(facts.visible_tokens.contains("original"));
assert!(facts.controls.contains("select:run"));

// Regex/division/comment ambiguity does not hide live controls.
let facts = structural_facts(r#"const re=/[/*]/; const ratio=w/2; // <input name="hiddenByComment">
const view=<select name="run"></select>;"#);
assert!(facts.controls.contains("select:run"));
assert!(!facts.controls.contains("input:hiddenByComment"));
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked scan::tests:: -- --nocapture`
Expected: FAIL because visible/control extraction is still lexical.

- [ ] **Step 3: Implement AST visible-text/control extraction**

Walk the parse tree iteratively. For `jsx_text`, add bounded visible tokens directly. For `template_string`, scan only the isolated template contents with the existing markup-text helper so HTML-string fixtures keep working; never scan plain `string` nodes as visible UI text. For `jsx_opening_element` and `jsx_self_closing_element`, recognize `select`, `input`, `button`, and `textarea`; read static `name`, `id`, and `type` attributes; skip hidden inputs and secret-shaped names. For template literals, reuse the existing control extraction helper on the isolated template contents. Remove lexical comment stripping from the main extraction path.

- [ ] **Step 4: Run scan tests**

Run: `cargo test --locked scan::`
Expected: PASS, including existing Unicode/secret/bounds tests or deliberately updated equivalents that reflect parser semantics.

- [ ] **Step 5: Commit**

```bash
git add src/scan.rs
git commit -m "extract visible controls from syntax"
```

### Task 3: Parser-backed event and serialization extraction

**Files:**
- Modify: `src/scan.rs`

**Interfaces:**
- Produces: `StructuralFacts.events` and `StructuralFacts.serialization` with the same descriptor/token formats as today.

- [ ] **Step 1: Write failing event/serialization tests**

Add tests proving JSX `onChange` produces `change` plus `change:run` when the control is named, direct `runField.onchange` after `form.elements.namedItem('run')` preserves the existing association, `addEventListener('click', ...)` produces `click`, and `serializeFinding`/`JSON.stringify` produce `finding` and `json` without reading comments or string literals.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --locked scan::tests:: -- --nocapture`
Expected: FAIL because event/serialization extraction is still lexical.

- [ ] **Step 3: Implement AST event extraction**

Track variable-to-control-name associations for variable declarators whose value is a `namedItem` call, including `as`/parenthesized/non-null wrappers. Detect direct assignments to member properties `onchange`, `onclick`, `oninput`, and `onsubmit`; detect `addEventListener` first string arguments; detect JSX event attributes and inline handlers inside template-controlled markup. Preserve generic event descriptors and named `event:name` descriptors without lowercase-loss of control names.

- [ ] **Step 4: Implement AST serialization extraction**

Inspect identifier and property-identifier syntax nodes for `serialize*`, `deserialize*`, `stringify`, and `json.parse`/`JSON.stringify` shapes. Derive bounded tokens such as `finding` from `serializeFinding` and add `json` for JSON parse/stringify. Do not inspect comments or string literal contents.

- [ ] **Step 5: Run scan tests**

Run: `cargo test --locked scan::`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/scan.rs
git commit -m "extract events and serialization from syntax"
```

### Task 4: Extractor provenance, parse status, and docs

**Files:**
- Modify: `src/scan.rs`
- Modify: `docs/local-model-candidate-mapping.md`
- Modify: `docs/rpd.md` only if current-stage wording becomes stale

**Interfaces:**
- Produces: scan node `pluginData["scan.extractor"] = "typescript-parser-v2"`; optional `pluginData["scan.parse"] = "partial"` when tree-sitter reports parse errors.

- [ ] **Step 1: Write failing provenance/parse-status test**

Scan a temporary synthetic root containing one valid file and one syntactically incomplete TSX file. Assert scan validates, extractor is `typescript-parser-v2`, the incomplete node has `scan.parse=partial`, and edges remain inferred.

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --locked scan::tests:: -- --nocapture`
Expected: FAIL because scan still records `typescript-static-v1` and no parse status.

- [ ] **Step 3: Implement provenance and parse status**

Set `scan.extractor` to `typescript-parser-v2`. Add `scan.parse=partial` only when `root_node().has_error()` is true or no tree is produced. Keep all values bounded and schema-valid.

- [ ] **Step 4: Update limitation docs**

Update `docs/local-model-candidate-mapping.md` so the parser-backed extractor limitation is recorded as addressed for comment/regex/division/JSX lexical ambiguity and ordinary string arguments, while dataflow/render provenance remains unresolved. Update RPD current-stage wording only if it still says this limitation is open.

- [ ] **Step 5: Run validation-focused tests**

Run: `cargo test --locked scan:: -- --nocapture` and then `cargo test --locked tests::validate -- --nocapture`
Expected: both PASS.

- [ ] **Step 6: Commit**

```bash
git add src/scan.rs docs/local-model-candidate-mapping.md docs/rpd.md
git commit -m "mark parser extractor v2 provenance"
```

### Task 5: Full verification and compatibility review

**Files:**
- Modify: any defects found during verification or review

- [ ] **Step 1: Run focused acceptance and compatibility checks**

Run: `cargo test --locked`, `cargo build --locked`, and `node tests/candidate-mapping-acceptance.mjs`.
Expected: PASS; candidate mappings remain inferred/unresolved/stale where before, with no automatic confirmation.

- [ ] **Step 2: Run full verification**

Run: `cargo clippy --locked --all-targets -- -D warnings`, `npm --prefix web test`, `npm --prefix web run build`, and `node tests/cli-http-parity.mjs`.
Expected: all exit 0.

- [ ] **Step 3: Inspect diff for trust-boundary regressions**

Confirm no code executes the scanned target, no scan edge loses `inferred`, no candidate is auto-confirmed, no real artifacts are committed, and dependency changes are limited to the approved parser crates plus transitive lockfile entries.

- [ ] **Step 4: Commit fixes if needed**

Use a focused commit message such as `fix parser extractor review findings`.

## Self-review notes

- The spec's import, visible-text, control, event, serialization, provenance, parse-status, trust-boundary, and verification requirements each map to a task.
- The plan does not decide the separate `pluginData` 50-key migration policy; that remains outside scope.
- Human reviewer timing and independent real-project proof remain separate evidence milestones.
