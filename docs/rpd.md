# Preview-Traceability RPD

**Status:** Product requirements. Requirements below describe intended behavior; delivery status is listed separately.

**Current stage:** Post-foundations v1 hardening. Implementation baseline: main [`952ea0e`](https://github.com/annrey/Preview-Traceability/commit/952ea0e1f548ed3ba58cd137f5a2990432c0d70e), 2026-11-25. The synthetic review loop and comparison slice are implemented; the workbench can review a supplied, pre-mapped artifact. v1.0 is still held because first-time authoring, the complete durable handoff, contract hardening, real-world proof, and portable release engineering are not yet closed.

## Goal

Let a reviewer point at something visible in an app, website, game, or prototype, explain what looks wrong, and hand Codex an exact starting point. The reviewer and the agent should be able to follow the same path from a visible object to its rules, implementation references, and recorded decisions, without guessing how they are connected.

Two questions drive the experience: **What is behind this object?** and **What might this change affect?** The preview is the starting point for a finding. The project map is the starting point for understanding the system.

## Scope and operating modes

| Mode | Input | Result | Boundary |
| --- | --- | --- | --- |
| Read-only mapping | User-selected snapshot, screenshot, diagram, source reference, or visible evidence export | A versioned map linking presentation, logic, and evidence; a local finding may be exported | Default. Do not run, instrument, or modify the target. |
| Isolated simulation | Workbench-owned fixture or, in a future extension, a supported declarative model | A preview that exercises modeled behavior without the target | Simulation never executes imported target code or HTML, writes target state, or implies that the original behavior ran. |
| Authorized hook | Explicit user approval for a specific evidence gap, target scope, and a reviewed hook plan | A limited, identifiable observation from a permitted test run | Optional exception, not a baseline dependency. No implementation today. Without approval, remain in read-only mapping or isolated simulation. |

The product is not a code editor, a live debugger, a background history collector, or an automatic repair agent. A reviewer can hand off a finding; any repair performed outside this product is a separate action. Imported evidence and real cloud or local test materials are not committed to GitHub. Repository examples use synthetic data.

## Review workflow

1. **Start with the product.** Open a functional simulation or a selected read-only artifact. Use the canvas to switch between product context and logic as needed; the bottom dock separates interacting with a simulation, selecting an object, and marking it. **Use** is unavailable for imported artifacts.
2. **Resolve the object.** Use the selected revision and a stable object ID. A screenshot rectangle is a locator, not the identity of a control. Distinguish identical visible names with separate review context; leave the original labels and pixels unchanged. If selection is ambiguous, show alternatives and wait for confirmation.
3. **Inspect and trace.** Explain the object's purpose and available rules before showing source and development records. 2D, 3D, text, and the CLI should use the same underlying IDs and typed relationships wherever they expose the same data. Direct incoming/outgoing links, structural dependents, and evidence links answer different questions.
4. **Mark and hand off.** Export a local finding containing the selected revision and object, the user's observation, and any available reference IDs. Codex or OpenCode can inspect the same selected bundle using an opt-in Skill and a structured CLI result. A failed anchor and a valid anchor with no direct evidence are different outcomes.

## Authoring and confirmation workflow

1. **Start from selected artifacts.** A first-use flow starts from user-selected captures, source subsets, diagrams, or evidence exports. Startup, empty, and unsupported inputs need explicit outcomes; do not silently substitute the synthetic demo.
2. **Generate candidates locally.** A source scan may draft module-level structure, but every generated edge stays unconfirmed and the draft stays local by default. A module locator is not a verified symbol, confirmed behavior, or execution evidence.
3. **Confirm explicitly.** Before promotion, show the exact edge, its matching basis, and the snapshot that will change. Preserve the inferred origin and the earlier bundle bytes. Bulk confirmation is not the novice default.
4. **Resolve sources read-only.** When a user explicitly selects a source root and revision, report resolved, missing, changed, and unchecked states separately. Missing source must not block offline review of a historical bundle.
5. **Import agent evidence narrowly.** Show which record key or fallback matched, expose competing candidates, and leave unmapped items unknown. A fallback never becomes a confirmed link silently.

## Evidence and interface contracts

- Every displayed link must be supported by an explicit mapping, a supplied record, or a clearly labeled candidate inference. An inferred match is not a confirmed binding. A source location is not an executed call; an AI message is not proof that the change happened.
- Keep imported records, static structure, simulation output, and authorized hook observations distinct in the UI and exported data. A hook may report an event within one run. It does not prove broader execution, authorship, or causation. A new simulation is not the original reported run.
- Rust validates inputs and supplies deterministic lookups and typed results. The browser presents the canvas and review controls. Adapters normalize user-selected inputs into the same versioned contract. Skills state when to invoke the tools and how to interpret failures; agents report what the evidence supports.
- The workbench-owned finding store may persist findings and the exact original bundle bytes locally. Persistence only means bytes were stored and can be re-read; it is not verification of the finding's claims. Exact bundle archival, direct evidence, and original-runtime receipts are separate outcomes.
- Use relative reviewed source anchors and stable IDs rather than labels or screen coordinates as identity. If a version no longer matches, do not silently reattach a finding or its evidence.

## Optional hook contract

Hooks may fill a concrete evidence gap only after considering read-only artifacts and simulation. The default flow must work without them. This section defines requirements for a future implementation, not authorization to install a hook now.

1. **Approval before installation.** Show what will be changed, why it is needed, the exact project and environment, the allowed files or insertion points, what is collected and where it is stored, the lifetime, and how it will be removed. Require explicit approval for that scope. Widening the scope or changing the collection purpose requires fresh approval. Do not install hooks in production under this RPD.
2. **Standard, searchable identity.** Assign a unique hook ID. For source insertions, use language-appropriate comments containing `PT-HOOK-BEGIN <hook-id>` and `PT-HOOK-END <hook-id>`; for an installation surface without comments, record an exact locator and the same ID in the manifest. Track the touched locations, original and installed fingerprints where applicable, output destination, and rollback instructions in a workbench-owned manifest. Do not store credentials in markers or metadata.
3. **Bounded observation.** Keep only the approved fields from the approved run; store results locally by default, label them as hook observations, and do not ship the hook with a release or upload its output automatically. Provide a disable switch independent of removal. A hook does not become an implicit dependency for the preview or target.
4. **Removal and verification.** Provide disable and remove operations by ID before shipping a hook feature. Remove only the marked change and hook-owned artifacts within scope. Verify that markers, registrations, and other hook-owned changes are gone and that the target still passes an agreed smoke check. Compare against the installation baseline without overwriting unrelated or later user edits. If removal conflicts with edits or cannot be verified, stop and report what remains.

## Acceptance gates and delivery status

| Gate | Pass condition | Status |
| --- | --- | --- |
| A1. Non-invasive default | Select and mark a mapped capture without executing target code or changing target files or settings. A workbench simulation is explicitly labeled and completes without a target connection. | Core fixture paths implemented. |
| A2. Visible object to logic | In a real browser, the two synthetic Review hotspots route to their respective targets and implementation references. Test standard and narrow widths, keyboard selection, and that search does not switch the selected target. | Historical browser receipt: [PR #22](https://github.com/annrey/Preview-Traceability/pull/22#issuecomment-7135740931) at branch head `6f8c0cf` (Chrome, CDP-driven): each same-label Review hotspot routes to its distinct target and implementation reference, at standard and narrow widths, via pointer and Tab+Enter keyboard selection. Project Map search does not switch the selected target. |
| A3. Finding to agent | Export a finding, use the CLI to resolve the same snapshot and object, and return supported links or an evidence gap. Distinguish malformed or missing anchors from a valid unresolved evidence question. A reviewer using only the handoff can identify the same object. | Historical end-to-end receipt: [PR #23](https://github.com/annrey/Preview-Traceability/pull/23#issuecomment-7136141154) on the `dafa1cc` product baseline: a real-browser export binds the bundle digest, `review` resolves the same snapshot and object, supported links or a declared evidence gap come back distinctly from malformed or missing anchors, and the exported JSON alone identifies the object. Exact original-bundle digest/archive readback is implemented. [Browser receipt](https://github.com/annrey/Preview-Traceability/pull/36#issuecomment-7159324632) at main `952ea0e`: in the synthetic overlap capture, choosing ready exports `target:review-ready` with the exact bundle digest, independent Rust `review` resolves ready rather than draft as `verified`, and a restarted workbench reopens the archived original rather than modified current bytes; altered digests fail and legacy no-digest findings remain `legacyUnverified`. Original runtime receipt verification remains unimplemented. |
| A4. Ambiguity | A hit shared by two mapped regions presents both qualified candidates. It creates no mark and changes no selection until the reviewer chooses. Single hits remain direct, and overlap handling is independent of rectangle order. | Historical browser receipt: [PR #24](https://github.com/annrey/Preview-Traceability/pull/24#issuecomment-7149950532), full matrix on `087d603` and picker-lifecycle delta on `7f8ed0d` (Chrome, CDP-driven): the overlapping Review band presents both qualified candidates in stable node-ID order without changing selection or pins, Escape or a caption choice dismisses cleanly, single-hit zones route directly in Select and Mark, keyboard activation targets the focused rectangle, and the picker stays reachable inside the clipping frame at narrow width. |
| A5. Authorized hook lifecycle | With no approval, nothing is installed. In an approved test fixture, install a marked hook, capture only approved fields, disable it, then remove only owned changes and verify cleanup. Include a removal conflict test that preserves unrelated edits. | Optional future scope; not implemented and not required to ship A1-A4. |
| B1. Cross-revision comparison | Select one stable control and show Before\|After with an evidence strip: each side names its snapshot, check rows name revision/method/expected/observed, a record without a structured check shows No check recorded, while an identified but unexecuted check shows Not run, and a missing counterpart keeps the original selection instead of guessing by label. | Historical browser receipt: [PR #26](https://github.com/annrey/Preview-Traceability/pull/26#issuecomment-7152075603) at `1ebaef1` (Chrome, CDP-driven) on the synthetic Start control fixture: the Before\|After columns order by bundle position, diff tables color added/removed/changed rows, the evidence strip separates the cli checks of each revision from the deliberately untested browser scenario, the v2-only record reports its missing counterpart without guessing, the comparison never moves the selection or the displayed snapshot, the stable control stays selected across revision switches, and a failed one-hop query reads "No direct call found (1 hop)" with the object's confirmed direct links. CLI, simulated, and browser checks are recorded separately in the fixture's own check rows. After that browser receipt, focused function and markup tests closed the mixed-relation blocker: documentation no longer masks confirmed or candidate support, candidates remain candidates, and absence wording is narrow. A release-candidate browser pass for the updated wording is still required. |

## v1.0 release criteria

The v1.0 bar is benchmarked against adjacent high-adoption open-source tools (Storybook, Penpot, buf, BackstopJS) and the failure mode of Sourcetrail, which stalled despite 16.5k stars because building its index was slow and error-prone. Each criterion is verifiable.

| # | Criterion | Pass condition | Benchmark |
| --- | --- | --- | --- |
| V1. Minutes to first value | A new user gets a usable graph from a real project within 10 minutes, through automated or semi-automated tooling. Hand-writing bundles is a fallback, never the primary path — AI-authored-by-hand is the last resort only. | Storybook `init`, buf zero-config; Sourcetrail's indexing cost is the warning |
| V2. Complete review loop | Author → mark → export → agent handoff → readback all work end-to-end: findings persist across reloads, exact-bundle digest verification closes on re-open, and an original run is distinguishable from a later reproduction. | BackstopJS approve workflow |
| V3. Trustworthy contract | The bundle schema carries semver and a migration commitment; every CLI output is machine-readable; intermediate states such as `legacyUnverified` cannot be misread as verified; `validate` does not pass missing source references silently — it reports them distinctly from verified ones, so offline review of a historical bundle stays possible while the absence is never invisible. | buf schema discipline |
| V4. Real-world proof | At least one real (non-synthetic) project completes the loop with a real agent export, documented. | none — our own floor |
| V5. Release engineering | Single-command install/run, version tags with release notes, README reflecting current capability. | Penpot self-hosting |

## Current v1.0 readiness

Baseline: main [`952ea0e`](https://github.com/annrey/Preview-Traceability/commit/952ea0e1f548ed3ba58cd137f5a2990432c0d70e), 2026-11-25. The [independent release-readiness review](reviews/2026-11-25-v1-release-readiness.md) held v1.0 at `e305826`; its R1 and R2 blockers were subsequently closed in [#33](https://github.com/annrey/Preview-Traceability/pull/33) with focused tests. Closing those blockers does not close V1-V5.

| Criterion | Current state | Evidence still required |
| --- | --- | --- |
| V1. Minutes to first value | **Partial.** `scan` drafts TS/JS relative-import candidates and `confirm` can promote reviewed links. First-time visual mapping and fresh-user timing are not established. | Time an unfamiliar reviewer from selected capture/source input to a confirmed symptom-to-source link and usable finding. Record assistance and corrections, not just file or edge counts. |
| V2. Complete review loop | **Partial.** The local store archives exact original bundle bytes, uses content-derived finding IDs, verifies acknowledgements/recovery against the intended anchor, and distinguishes missing, unreadable, and damaged store states. The synthetic overlap ready-choice export now has browser-to-Rust readback, wrong/legacy digest controls, and archived browser reopening after restart at main `952ea0e`; unavailable and damaged archive browser negatives were verified separately in [#35](https://github.com/annrey/Preview-Traceability/pull/35#issuecomment-7158351265) at `a99940a`. Original-runtime receipt verification is still not closed. | Prove original-run availability distinctly from later reproduction, then repeat the durable handoff on a portable release candidate. |
| V3. Trustworthy contract | **Not met.** Relation lifecycle, digest parity, candidate separation, and exact-byte review improved, but machine-readable CLI failures, revision-aware source resolution, schema migration, import-mapping basis, and the stale async error case remain open. | Shared negative cases for confirmed vs candidate, documented vs supported, missing check vs not run, invalid vs unavailable source, wrong vs absent digest, and legacy or unsupported schema. |
| V4. Real-world proof | **Not established.** The Windows field report demonstrates review value and recurring cost drivers, not the complete gate. | One consented local workflow with a real symptom, real agent export, and a second reviewer reopening the evidence unassisted. Keep originals local; document only sanitized conclusions. |
| V5. Release engineering | **Not established.** The documented path is still a source build; portable packaging, asset lookup outside the checkout, upgrade/rollback, and promised-platform coverage are not demonstrated. | Start a portable package outside its source checkout; verify launch, assets, persistence, restart, release notes, and rollback while preserving local records. |

Immediate sign-off order: close explicit original-run availability for the durable handoff, then a fresh-user authoring pilot with one real local agent handoff, then portability qualification. Do not mark a dependent conclusion verified past its earliest untested premise.

## Milestone order toward v1.0

1. **Semi-automatic graph authoring** (V1) — still the largest item and the main adoption risk; prove it with a timed fresh-user pilot rather than more fixture counts.
2. **Finding readback and persistence** (V2) — explicit original-run availability; synthetic overlap ready-choice readback is now verified at main `952ea0e`.
3. **Contract hardening** (V3) — machine-readable failure shapes, revision-aware source resolution, schema migration, import candidate basis, strict validation semantics, and stale async error handling.
4. **Real-world proof** (V4) — one consented, redacted project and agent handoff that a second reviewer can reopen.
5. **Release engineering** (V5) — portable install/run, version tags, release notes, upgrade and rollback discipline.

A5 hooks remain optional scope, considered only when a specific review cannot be resolved with selected artifacts or simulation.

## Related documents

- [Decision history](requirements-and-decisions.md)
- [Mapping contract and captured example](mapping-contract.md)
- [Canvas workbench](canvas-workbench.md) and [classified graph](classified-graph.md)
- [Review workflow](review-workflow.md) and [agent integration proposal](agent-integration.md)
- [Relation consistency contract](relation-consistency.md) and [task-contract audit](task-contract-audit.md)
- [Original-run receipt design draft](original-run-receipt-design.md) — decision draft only; not approved or implemented
- [Windows workspace field report](windows-workspace-field-report.md) and [v1 release-readiness review](reviews/2026-11-25-v1-release-readiness.md)
