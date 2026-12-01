# Next session: Preview-Traceability follow-ups

**Date:** 2026-11-30  
**For:** the session that is setting up the cloud environment. This file is the work list. Do not re-open the items marked done.

**Pinned revisions**

- Preview-Traceability implementation: [`9d12c38`](https://github.com/annrey/Preview-Traceability/commit/9d12c38b75228a88dd7b72a329d04ae1e1b0830c) on `cursor/scan-declared-anchors-1f8c`. Pull request [#58](https://github.com/annrey/Preview-Traceability/pull/58). CI on that commit: rust and web both succeeded.
- H5GAME sample, read only: `9e08243a81da8bb07ebe0fbd00fdc981a5c5a6b1`. Do not commit H5GAME, and do not copy its source or the scanned bundle into this repository. Reproduce each case with a synthetic fixture.

**Already done in #58.** `scan` writes a `codeLinks` symbol only when it is a top-level declaration (file stem if that stem is declared, otherwise the first exported local name, otherwise the first top-level declaration). A relative import that does not become an edge is `scan.unresolved` with a reason (`unresolved`, `non-module`, `escaped`, `external`, `dropped`). A loader suffix (`?` or `#`) stays unresolved. A root `index.html` of at most 1 MiB becomes a component and links only to resolved script modules. Commented scripts are ignored. Non-ASCII text before `<script` must not panic. The snapshot label is `Scanned draft — all links unconfirmed` and does not embed the machine path. `cargo clippy --locked --all-targets -- -D warnings` is the CI gate; HTML comments use `strip_prefix`.

**H5GAME read-only scan, not a committed artifact.** 35 nodes, 101 inferred edges. `module:index.html` → `module:src/main.tsx` → `module:src/App.tsx`. `src/main.tsx` records `./index.css=non-module`. `validate --source-root <H5GAME> --source-revision h5game-sample` reported `resolved`, 30/30, zero `symbolNotFound`. That is syntactic presence only. The game, its London validators, and a browser preview were not run.

## Do this next

### 1. A JSX text `&` marks the whole file partial and drops the anchor

**Observed on the sample, then reduced.** Tree-sitter `ERROR` nodes, one each:

- `src/components/AiScenarioModal.tsx` line 233, the JSX text `AI PIPELINE & URBAN SCENARIO STUDIO`
- `src/components/AkTitleModal.tsx` line 117, the JSX text `进入自由都市 · 生活模式 & 建造模式`

`root_node().has_error()` is therefore true, `scan.symbolbasis` is `unparsed`, and `codeLinks` is omitted. Relative imports from both files were still linked (`akConfig`, `akTypes`, and for the title modal also `akRoguelike`). The TypeScript compiler was not asked whether it accepts the raw `&`.

**Outcome to implement.** Keep a real syntax error from producing a source anchor. Record where the parse error is, as a line and column, without copying source text into the bundle. Decide explicitly whether an `ERROR` that is only JSX text (an unescaped `&`) still allows a declared-symbol anchor. If it does, `validate --source-root` must resolve that symbol. If it does not, the node stays `unparsed` and the location is still visible.

**Negative case.** A file whose export itself does not parse, such as `export function (`, must stay `unparsed` and must not gain `codeLinks`. A fixture with only `export function View(){ return <p>& title</p>; }` is the JSX-text case. Do not use the H5GAME files as the committed fixture.

### 2. The declaration fallback is a real name and a weak module anchor

When the file stem is not declared and nothing is exported, the anchor is the first top-level declaration. On the sample that selected `assert` in the `scripts/validate-london-*.ts` files and `GEMINI_FAST_MODEL` in `server.ts`. `validate` then reports `resolved`. That means the name is declared. It does not mean the name is the module entry.

**Outcome to implement, if the product should change.** Keep `scan.symbolbasis=declaration` distinct from `stem` and `export` in anything a reviewer could read as the module entry. A possible rule: do not emit `codeLinks` for the declaration fallback, and leave `scan.symbolbasis=declaration` so the absence stays visible. The alternative, emitting the first declaration, is what #58 does today.

**Negative case.** An exported function must still win over an earlier unexported const. `export const secretName = 1; export function open() {}` with a file stem that matches neither must anchor to `open` with basis `export`. A stem that is declared must still win over a different export.

### 3. Anonymous default exports have no anchor

`src/main.tsx` is `createRoot(...).render(<App />)` plus imports. `vite.config.ts` is `export default defineConfig(...)`. Both are `scan.symbolbasis=absent` and have no `codeLinks`. `src/main.tsx` still has the edge to `App.tsx` and the CSS gap.

**Do not** write the symbol `default` until `lookup_source_symbol` can confirm a default export. Emitting `default` today would fail source resolution or claim a declaration that is not there.

**Outcome if implemented.** A default export with a name (`export default function App`) already anchors to `App` when that name is the stem or the export. An anonymous default export needs its own basis, for example `scan.symbolbasis=default`, and a resolver result that means “a default export is present” rather than “a declaration named default exists”.

**Negative case.** A file with no default export and no declaration stays `absent`. A named default export does not change basis to the anonymous form.

### 4. Path aliases are not read

H5GAME `tsconfig.json` maps `@/*` to `./*`, and `vite.config.ts` aliases `@` to the project root. Current H5GAME imports are relative, so this sample did not produce an unresolved `@/` import. `scan` only links `./` and `../` specifiers. A bare `@/src/a` import is dropped as a package import, which is the wrong outcome if the selected project’s `paths` map it inside the tree.

**Outcome to implement.** Read `paths` or `baseUrl` only from a config inside the selected root. A mapped relative target becomes an inferred edge when the file resolves. An alias that does not match, or that escapes the root, is `scan.unresolved` (`unresolved` or `escaped`), not an edge.

**Negative case.** `import x from 'react'` stays absent, not a gap and not an edge. `import x from '@/outside'` that normalizes above the root is `escaped`. Do not confirm alias edges.

## Leave as recorded behavior

- Package imports (`react`, `lucide-react`, `express`) produce no links and no `scan.unresolved` entry. They are external packages, not missing project files.
- A stylesheet such as `./index.css` is `non-module` on the importer. It is not a node and not a confirmed dependency. The preview page does not link it.
- `docs/review-findings.md` describes an older tree (it reports 10 Rust tests and a 655-line `main.ts`). It is not the current defect list. The comparison support kinds in `web/src/compare.ts` (`confirmed`, `candidate`, `adjacent`) are already separate; do not reopen that audit from the 2026-11-25 note unless a new check fails.

## Environment notes from the session that produced #58

These were required on that VM. They are not a claim about the environment the next session is building.

- `rustc 1.83` could not resolve `Cargo.lock` because `time-core` 0.1.9 needs Cargo edition 2024. `rustup` stable `1.100.1` built the crate. CI uses `dtolnay/rust-toolchain@stable`.
- Linking failed with `rust-lld: unable to find library -lstdc++` until `g++` / `libstdc++-13-dev` was installed and `LIBRARY_PATH` included `/usr/lib/gcc/x86_64-linux-gnu/13`.
- The CI Rust job runs `cargo clippy --locked --all-targets -- -D warnings` before tests. A warning fails the job and skips the test step.
