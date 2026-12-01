# Distance to a formal v1.0

**Outcome:** Say how far main is from a formal v1.0 in product terms. v1.0 remains on hold. This review does not implement a feature and does not call the release ready.

**Pinned revision:** [`8d4d987`](https://github.com/annrey/Preview-Traceability/commit/8d4d9878dd6bd608db319b41ecb568aacc2d5979) on `origin/main` (`8d4d9878dd6bd608db319b41ecb568aacc2d5979`). That commit is the squash of the unconfirmed-link and JSX visible-text restack. The same main includes the field-card plan, compare-base, hover-anchor, and confirm-one-edge squashes. `git tag -l` on this fetch returned no tags.

**What was read:** [RPD](../rpd.md) gates A1–A5, B1, and V1–V5; [field-card workbench](../field-card-workbench.md); the 2026-11-30 receipts named below; `src/scan.rs` (`syntax_import_specifiers`, `load_module_alias`, the JSX visible-text test); `web/src/main.ts` (the `[data-node]` hover tip); `web/src/space.ts` and `web/src/scene3d.ts` (pointer handling). No test, browser, scan, portable package, or H5GAME command was run for this note. Every earlier pass is a prior receipt, pinned to the SHA that receipt names, not a new run on `8d4d987`.

## Where the product is

A designer on this main can scan a TypeScript or JavaScript tree, append a later snapshot, confirm one link in the workbench, hover a recorded anchor on an HTML node, compare one object with another snapshot without that base following the next object, and read that an unconfirmed link is not proof.

That is a local review loop on a draft graph. It is short of a release a new person can trust on their own project. Nobody unfamiliar with the workbench has been timed from a capture to a confirmed symptom-to-source link. No independent project has been handed to a second reviewer. There is a Linux candidate package and notes for `0.1.0-rc`, and there is no tag, no signature, and no run of that handoff on another operating system. The field card is a design document. Hovering a 3D sprite does not name a source anchor. A scan still misses some expression strings that are not bare string or substitution-free template children, still records `import type` as an inferred edge, and still leaves a Vite alias unread when it is unused.

## What a designer can do on this main

Each row is behavior present in `8d4d987`. The check that established it is a prior receipt.

| A designer can | On main as | Prior receipt, not re-run here |
| --- | --- | --- |
| Scan a TS/JS tree into an unconfirmed draft, including a declared anchor, a JSX-text `&` that still anchors, an anonymous default, and a root `tsconfig` or `jsconfig` alias | `cc4075c`, `72d74d7` | [Scan sample](2026-11-30-h5game-sample-scan.md), [scan follow-ups](2026-11-30-scan-followups.md), pinned to `ae7eda7` |
| Append a later snapshot without rewriting a confirmed edge that is still present | `039ff74` | [Scan iterate](2026-11-30-scan-iterate.md), pinned to `be935fe` |
| Confirm one link while `serve` is open, leaving `inferred` true. The built-in demo stays read-only | `b53233a` | [Confirm one edge](2026-11-30-confirm-one-edge.md), pinned to `083e75b` |
| Hover an HTML node and see only a source anchor the bundle already stores | `7e6d442`, wired in `web/src/main.ts` to `[data-node]` | [Hover anchor](2026-11-30-hover-anchor.md), pinned to `a8c05b1` |
| Compare one object with another snapshot. The base stays with that object and clears when another object is selected | `11bbb6e` | [Compare base](2026-11-30-compare-object-base.md), pinned to `8b25101` |
| Read that an unresolved, inferred, or stale link is not proof, including when a confirmation note is stored | `8d4d987` | [Review follow-ups](2026-11-30-review-followups.md), pinned to `1d57ddc` |

A two-character Han label can match `scan.visibletext` as a ranking signal. That match does not confirm an edge. Prior receipt: [Han label match](2026-11-30-cjk-label-match.md), pinned to `ba1aca6`.

## V1–V5

### V1. Minutes to first value — Partial

`scan` drafts a TS/JS graph, `confirm` can promote one reviewed link, a later snapshot can be appended, root TypeScript path aliases can become inferred edges, and bare JSX string children can become visible text. The candidate ranker and the 3m20s AI-proxy dogfood remain directional pilot evidence, as the [timing protocol](../human-timing-protocol.md) already says. That protocol is a draft. It has not been executed.

**Next check still required:** Time an unfamiliar human reviewer, under that protocol, from a selected capture and source slice to one confirmed symptom-to-source link and a usable finding. Record help and corrections. This review did not do that.

### V2. Complete review loop — Partial

The synthetic author, mark, export, handoff, and exact-byte readback loop is already on main from [PR #40](https://github.com/annrey/Preview-Traceability/pull/40) and [PR #42](https://github.com/annrey/Preview-Traceability/pull/42). Since the 2026-11-25 review, main also has one-edge confirmation, an inspector compare base that stays with the object, and the Linux candidate repetition of ready-versus-draft review, restart readback, package replacement, and a digest mismatch. Those are prior receipts. The [field-card plan](../field-card-workbench.md) describes the shared card a person and an agent would read, and `b4564c4` adds only that document.

**Next check still required:** On `8d4d987` itself, confirm one served link, export a finding, restart, and show the earlier finding still bound to the pre-confirm digest while the new comparison stays on the object that chose the base. The pieces were checked on earlier SHAs. They were not replayed together here.

### V3. Trustworthy contract — Met

Met for the synthetic contract cases already receipted. Schema semver, machine-readable CLI failures, `legacyUnverified`, and the separation of confirmed versus candidate, missing check versus not run, and wrong versus absent digest are covered by the prior [negative-evidence file](2026-11-30-contract-negative-evidence.json). `8d4d987` adds the sentence that an unresolved, inferred, or stale link is not proof, so a stored note is not a verification. This review did not re-run that file.

**Next check still required:** Re-open an unresolved mapping on this SHA in both the browser and the CLI and show it still reads as unconfirmed. The wording check is a prior receipt on `1d57ddc`, not a run of the squash commit. The `import type` limit below is a scan classification gap. It does not withdraw the receipted negative cases, and it was not executed here.

### V4. Real-world proof — Not established

The dogfooding proof is a regression in this repository. The Windows field report shows review cost, not a finished handoff. The H5GAME notes are prior read-only scan receipts of draft shape and symbol presence. They do not run the game, do not export a finding to an agent, and do not include a second reviewer. No H5GAME file was read or written for this review.

**Next check still required:** One consented independent project, a real symptom, a real agent export, and a second reviewer who can reopen the same evidence unassisted. Keep the originals local.

### V5. Release engineering — Partial

A Linux portable package can serve its own assets outside the checkout, fail closed when they are missing, and repeat the synthetic handoff. That is the prior [release-candidate receipt](2026-11-30-release-candidate.md), pinned to `e94345c`, and the prior [portable smoke](2026-11-30-portable-smoke.json). [Release notes](../release-notes/0.1.0-rc.md) describe `0.1.0-rc` and say they are not a v1.0 release. This fetch has no git tag.

**Next check still required:** A version tag, a signature, and the same handoff on another operating system. None of those were run here.

## Other gates, still in the same hold

A1–A4 and B1 have historical browser receipts on older SHAs, plus the Linux candidate’s comparison wording in the release-candidate receipt. This review did not replay them. A5 stays optional and unimplemented: the [hook contract](../rpd.md#optional-hook-contract) is a requirement for a future implementation, and the tree has no hook installer. Shipping A1–A4 does not require A5.

## Open on purpose

These stay open. This review found no newer evidence that closes them.

- Unfamiliar human reviewer timing (V1). The protocol is unexecuted.
- An independent real project plus a second reviewer (V4).
- A release tag, signing, and other operating systems (V5). The tag list on this fetch is empty.
- A5 hooks, optional and unimplemented.
- The field-card prototype. [field-card-workbench.md](../field-card-workbench.md) says it is a plan, and `b4564c4` changes only that plan and one RPD sentence.
- 3D sprite hover. The anchor tip follows HTML `[data-node]` elements. `web/src/space.ts` moves a sprite only while dragging. `web/src/scene3d.ts` hover changes the cursor and the focus highlight. Neither shows `anchorHint`.
- Scan visible text. The prior follow-up receipt shows `{"Save"}` and a substitution-free template become `scan.visibletext`, and a function-argument string does not. Expression strings that are not bare string or template children stay out. That test was not re-run.
- `import type` is still an inferred edge. `syntax_import_specifiers` records the source of each `import_statement` and `export_statement` and does not branch on a type-only keyword. The edges it emits are `dependsOn` with `inferred: true`. No fixture was scanned for this note.
- A Vite alias is unread when unused. `load_module_alias` reads a root `tsconfig.json`, or `jsconfig.json` when no tsconfig is present. It does not read `vite.config`. The scan-follow-ups receipt already records that limit.

## Nearest engineering step

Separate a type-only import from a value `dependsOn` before a designer confirms it. Confirmation already rewrites one inferred edge to `confirmed` and leaves `inferred` true. A type-only import is still that kind of edge, so the write can store a confirmed dependency for a binding that is not a runtime import. The synthetic negative case is a value import that remains an inferred `dependsOn` edge. This is a scan classification change. It is not the human timing study, not the field-card prototype, and not a release tag.
