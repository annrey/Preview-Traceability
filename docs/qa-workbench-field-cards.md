# QA workbench field cards

Base for this design: `b6699e8e9751f60f0766a37d289264b964628c2e`. Scope is a local, synthetic review loop. Imported targets remain read-only; only workbench-owned data may be written.

## Status

**Implemented at the base:** immutable finding submissions and exact original bundle archive; archived finding reopen and digest/anchor checks; snapshot comparison and original-run receipt support. See [RPD](rpd.md) and [original-run receipt design](original-run-receipt-design.md) for their existing verification and limitations.

**Incremental implementation:** The saved-finding inspector has a browser-local queue filter and append-only event keys for candidate snapshot links and scoped receipts. Entries are bound to a finding ID and original bundle digest; candidate choices are restricted to snapshots within the reopened original archive. Events persist in the browser origin, not in the server finding store, and are not portable across browsers or machines. Storage corruption and digest mismatch are surfaced. This is an initial slice, not a complete QA workbench.

**Verified for this increment:** See the revision-pinned evidence table in the draft PR and handoff. A specification or stored event is not proof of a runtime observation.

**Still proposed:** A complete QA queue with saved Awaiting retest, Retest failed, and Evidence missing filters. A field card refers to a stored finding ID and exact original bundle digest, and records a candidate revision and scoped retest receipts separately from the immutable finding and bundle. Opening a row restores the archived bytes and exact snapshot/object and, when recorded and supported, the view. Missing, damaged, or ambiguous references remain visible and never trigger label, coordinate, or proximity remapping. Canvas findings open the same card. Preview and Logic remain available. Comparison shows original and candidate evidence with a short chronological strip.

A minimal versioned card/event has a stable ID, finding ID, original digest, optional candidate revision and digest, and receipts with unique IDs, outcome (`not-run`, `blocked`, `pass`, `fail`), scope, source (`original-observation`, `later-retest`, `fixture-simulation`) and evidence pointers. Optional display locators include frame/region, camera, animation clip/time/frame and environment/case ID. Stable snapshot/object IDs establish identity; display locators do not. Idempotent submissions use the same ID and payload; conflicting reuse is an error. Read back by ID after an uncertain acknowledgement. Keep triage, bundle/anchor integrity and retest outcome independent. No merge or screenshot automatically passes QA or proves a code path ran, and no result closes QA automatically.

## Synthetic acceptance cases

1. Web selected-message handoff: show the old and candidate captures, the explicit sidebar → route → Rust storage mapping, and a scoped later test or fixture result. The mapping is not a runtime trace. No real Windows export is included.
2. Game landing: show the visible foot-ground gap with actor, clip, time and view as supplied; do not attribute it to animation or collision. Contrast an untested or ambiguous update. Both cases must traverse queue → exact original context → comparison → receipt readback. Keyboard selection, restart continuity, missing references and conflicting retries need explicit checks.

A reviewer must be able to distinguish the version with the symptom, the candidate, the exact test and scope, and unknowns. Fixture/browser simulation is not independent Windows or real-world validation.

## Optional read-only Codex reviewer contract

Use the existing offline CLI and Skill first. Supply only the selected bundle identity, selected finding/card, explicit observation and receipt IDs, and the smallest excerpts or evidence pointers needed for the question. Return structured observation/receipt IDs, citations to supplied evidence, and explicit unknowns. The reviewer cannot mutate the target or turn a locator, digest, screenshot, candidate link, or unexecuted check into runtime proof. The versioned CLI envelope, `result.bundleVerification`, and `error.code` must be handled as distinct results.

A future API adapter is optional and requires separate approval of data and limits. It must follow the [OpenAI Developers secure key workflow](https://developers.openai.com/api/docs/guides/production-best-practices/) and current official guidance; no credentials, raw traces, source, or private history are uploaded in this increment, and no live request or billed call is made.

## Design references

[buildingSMART BCF](https://technical.buildingsmart.org/standards/bcf/) informs revision, object and viewpoint handoff. [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer) informs retaining original steps and snapshots. [Unreal Engine Blueprint Debugger](https://dev.epicgames.com/documentation/unreal-engine/blueprint-debugger-in-unreal-engine) informs labeling explicitly observed runtime paths. [AppFlowy database views and comments](https://appflowy.com/blog/appflowy-updates-charts-database-comments-page-templates-feeds-and-more) informs queue/detail interaction. These are interaction references, not copied implementation code.

## Portable card increment

The finding inspector can create a version-1 portable card from a rehashed stored finding, its exact archived original bundle, an explicitly selected candidate bundle file, a candidate snapshot and counterpart object ID, and one scoped receipt. The card ID is the SHA-256 of a deterministic JSON serialization. The reader imports a card or reopens one by ID from IndexedDB (with read compatibility for cards stored by older builds), verifies all three byte hashes and the original anchor, and shows an explicit field comparison or a missing-counterpart message. The envelope includes the full finding and both bundle texts. The size gate is the UTF-8 byte length of the exported card file (pretty-printed JSON plus its trailing newline), at 8 MiB maximum, which is the same limit import applies to that downloaded file. Share a card only when those contents are approved. Human check: download the card, then import that file in another browser. That two-browser pass is separate from the automated comparison of the downloaded bytes. It is a portable file bridge, not a server-side event ledger: browser storage and IDs do not synchronize, and importing a card does not install its original bundle into the server archive; use the review-only action to restore its original on the canvas without loading or modifying live board notes. The reader appears in the Finding tab when an object is selected. Candidate pairing and receipt claims are user supplied; neither digest nor comparison proves execution, lineage, or QA closure.

The checked-in [web](../examples/qa-portable/web-selected-message.json) and [game](../examples/qa-portable/game-landing.json) cards are synthetic. Both deliberately use snapshot ID `review` in different bundle digests. The game card states the observed gap and leaves its cause unknown. These are fixture simulations, not real-world retests. See the PR for revision-specific verification and the remaining browser and Rust checks.

## Queue and review-only restore

A stored finding row looks for portable cards matching both the finding ID and original bundle digest. One match opens automatically; multiple matches require an explicit choice. Marking a canvas object looks for stored findings matching the current bundle digest, snapshot ID and object ID; it opens a unique finding and leaves ambiguous matches for the reviewer to choose. This does not infer identity from labels or coordinates. A portable card's **Open original context (review only)** button explicitly reloads the exact original from the verified card without writing to the server archive or changing imported files. **Return to prior workbench** removes the card selector and reloads the prior URL. Unsaved finding drafts require confirmation before the reload. View geometry is not restored. Export buttons label the inclusion of both complete bundles and require an explicit click.

Chromium 141 automated UI checks exercised both synthetic fixtures: import, byte-exact export, original restore, reload, and return to the live workbench. The test used a stubbed board response with matching snapshot and object IDs and verified that live notes were neither read nor written in portable review. A valid 6 MiB card imported, restored, reloaded, and exported with the same candidate bytes; an existing Web Storage card still opened by ID. These synthetic checks do not constitute an independent human retest.
