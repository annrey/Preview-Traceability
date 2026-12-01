# Scan follow-ups

**Outcome:** A JSX-text `&` can keep a declared-symbol anchor. A real syntax error cannot. A name that is only the first unexported declaration is not written as the module entry. An anonymous default export is its own anchor. A root `tsconfig` or `jsconfig` can map a bare specifier to an inferred edge inside the selected tree.

**Pinned inputs:** Implementation [`ae7eda7`](https://github.com/annrey/Preview-Traceability/commit/ae7eda775b18d244b0e19887cdbe0a7a01cd42d9) on `cursor/scan-followups-f430`, based on [`cc4075c`](https://github.com/annrey/Preview-Traceability/commit/cc4075ce9bae96382025d849c2b74b7c9d0cf6e6), the squash of [#58](https://github.com/annrey/Preview-Traceability/pull/58). The work list is [the next-session handoff](2026-11-30-next-session-handoff.md). H5GAME sample, read only: `9e08243a81da8bb07ebe0fbd00fdc981a5c5a6b1`. Nothing from that checkout was copied or committed. The draft used for the sample check was written only under `/tmp`.

**Decision on the JSX `&`.** TypeScript accepts a raw `&` in JSX text. Tree-sitter reports an `ERROR` for it. Recovery replaces each such `&` with one space and reparses. The substitute is one byte, so other token offsets stay on the original source. Recovery is used only when every `ERROR` contains a recoverable `&`, there is no `MISSING` node, and the reparse is clean. `&&`, `&=`, and a character reference are not recovered. A file that still has an unexplained error stays `scan.parse=partial`, `scan.symbolbasis=unparsed`, with `scan.parselocation` as `line:column` and no `codeLinks`.

**Allowed side effects:** `scan` output for symbol choice, `scan.parse`, `scan.parselocation`, `scan.symbolbasis`, `scan.unresolved`, and `codeLinks`. `lookup_source_symbol` treats the symbol `default` as “a default export is present.” No writes to a scanned tree. Alias edges stay `inferred`.

## Checks

| Check | Result |
| --- | --- |
| JSX text `&` keeps the declared anchor | **Verified.** Synthetic `View.tsx` (`<p>& title</p>`) and `Panel.tsx` (`AI PIPELINE & URBAN`) are `scan.parse=jsx-text`, basis `stem`, with `codeLinks`. `validate --source-root` on the `View` bundle reported `resolved` for symbol `View`. |
| A broken export stays unparsed | **Verified, negative.** `export function (` is `scan.parse=partial`, basis `unparsed`, location `1:1`, and has no `codeLinks`. `lookup_source_symbol` returns `Unparseable`. The location value contains no source text. |
| Declaration fallback is visible and has no module entry | **Verified.** `function assert() {}` in `check.ts` is basis `declaration` and has no `codeLinks`. On the H5GAME sample, `server.ts` and `scripts/validate-london-geo.ts` are basis `declaration` with no `codeLinks`. |
| An exported function beats an earlier const | **Verified, negative.** `export const secretName = 1; export function open() {}` anchors to `open` with basis `export`. A declared file stem still wins over a different export. |
| Anonymous default is its own anchor | **Verified.** `export default defineConfig()` is basis `default`, symbol `default`. `lookup_source_symbol` of `default` is `Found`. `export default function App` stays basis `export` and symbol `App`. `validate` on the H5GAME sample resolved `vite.config.ts` as symbol `default`. |
| No default and no declaration stays absent | **Verified, negative.** `createRoot(...).render(App)` with no default export is basis `absent`, no `codeLinks`, and lookup of `default` is `NotFound`. Sample `src/main.tsx` stays `absent`. |
| Root `paths` and `baseUrl` add inferred edges | **Verified.** A JSONC `tsconfig.json` inside the fixture root maps `@/*` to `./*` and `baseUrl` `.` maps `src/b`. Both become inferred edges. `import x from 'react'` adds no edge and no `scan.unresolved` entry. |
| An alias that leaves the root is a gap | **Verified, negative.** `@/*` mapped to `../secret/*` records `@/outside=escaped` and adds no edge. With no config in the root, `@/src/b` adds no edge and no gap even when `src/b.ts` exists. |
| H5GAME sample, read only | **Verified, command.** Same revision as the earlier receipt: 35 nodes, 101 inferred `dependsOn` edges, label without the machine path. `AiScenarioModal.tsx` is `jsx-text` at `233:33`, symbol `AiScenarioModal`. `AkTitleModal.tsx` is `jsx-text` at `117:35`, symbol `AkTitleModal`. `validate --source-root` reported `resolved`, 28/28. The earlier 30/30 count included declaration fallbacks that this change no longer emits. |
| Gameplay, London validators, browser preview | **Not run.** |
| Vite `resolve.alias` | **Not read.** Only a root `tsconfig.json`, or `jsconfig.json` when no tsconfig is present. `extends` is not followed. |
| Web suite | **Not run.** This change does not touch `web/`. |

`cargo test --locked`: 188 passed. `cargo clippy --locked --all-targets -- -D warnings` passed. The focused scan tests cover the synthetic fixtures above, including the negative cases.
