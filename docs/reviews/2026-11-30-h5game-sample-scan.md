# H5GAME sample scan

**Outcome:** A scanned draft must not treat a file name as a source symbol, and a relative import that does not become an edge must stay visible as a gap. H5GAME is a read-only sample. Nothing in that checkout was modified or committed.

**Pinned inputs:** Preview-Traceability working tree after this change. H5GAME `9e08243a81da8bb07ebe0fbd00fdc981a5c5a6b1`. Snapshot id supplied to `scan`: `h5game-sample`. The draft was written only under `/tmp` and is not part of this repository.

**Allowed side effects:** `scan` output for symbol choice, `scan.unresolved`, `scan.symbolbasis`, the root `index.html` node, and the snapshot label. No writes to the scanned tree.

## Checks

| Check | Result |
| --- | --- |
| File stem is not a symbol unless declared | **Verified, function level.** `examples/scan-sample/src/app.ts` anchors to exported `main`. Looking up `app` is `NotFound`. A class method named like the file, and an export alias, are not chosen. |
| Missing, non-module, query, and external references stay gaps | **Verified, function level.** `./missing-panel` is `unresolved`, an existing `.css` file is `non-module`, `./helper?raw` does not become an edge, and `https://example.test/lib.js` is `external`. A commented script does not link. |
| Non-ASCII text before `<script` does not abort the scan | **Verified.** The synthetic page title is `都市`. The first H5GAME scan panicked inside `都` (`end byte index 7 is not a char boundary`) before this fix; the rerun completed. |
| H5GAME draft shape | **Verified, read-only command.** 35 nodes, 101 inferred `dependsOn` edges. `module:index.html` → `module:src/main.tsx` → `module:src/App.tsx`. `src/main.tsx` records `./index.css=non-module`. The snapshot label does not contain the machine path. |
| Source resolution of the anchors that were emitted | **Verified, read-only command.** `validate --source-root <H5GAME> --source-revision h5game-sample` reported `resolved` with 30/30 references `resolved` and zero `symbolNotFound`. This is syntactic presence in that checkout, not execution or authorship. |
| Modules with no checkable anchor | **Verified as a distinct absence.** `scan.symbolbasis` was `unparsed` for `AiScenarioModal.tsx` and `AkTitleModal.tsx` (their relative imports were still linked), and `absent` for `src/main.tsx`, `vite.config.ts`, and `index.html`. Those five nodes have no `codeLinks`. |
| H5GAME gameplay, London validators, or browser preview | **Not run.** The scan does not start the game or prove a behavior. |
| `tsconfig` path alias `@/*` | **Not exercised.** Current H5GAME imports are relative. `scan` does not read `paths`. |

`cargo test --locked` scan module: 43 passed, including the negative cases above. The full Rust suite on this tree: 185 passed. No H5GAME files were written.

## What the sample shows, and what it does not

The preview surface is the root page, then `src/main.tsx`, then `src/App.tsx`. `App.tsx` is the hub: the draft links it to the HUD components and the game modules. `server.ts` and `vite.config.ts` have no relative project imports, so they have no `dependsOn` edges. `server.ts` anchors to the first top-level declaration, `GEMINI_FAST_MODEL`; that lookup succeeding only means the name occurs as a declaration.

Two component files still parse as partial. Their edges were recovered, and they correctly have no source anchor. The grammar node was not isolated in this receipt. The follow-up is [the next-session handoff](2026-11-30-next-session-handoff.md): each file has one JSX-text `&` error, and that note lists the remaining scan work. Package imports such as `react` and `lucide-react` stay absent, which is the existing external-package rule, not a gap record.
