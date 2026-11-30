# Inspector compare base follows the selected object

**Outcome.** The inspector control compares one object with another snapshot. A base chosen for that object stays only while that object remains selected. Selecting a different object clears the base and shows the new object's own record. The label names the object: "Compare {caption} with". The 3D Space "Compare with" control stays a snapshot overlay and is not cleared by object selection.

**Allowed side effects.** `state.compareBase` and `state.compareBaseObjectId` only. No bundle bytes, findings, scan output, or confirmation state.

**Negative case.** A newly selected object whose id is the previous snapshot id (`v1`) must not keep that snapshot selected. Re-rendering the same object must not clear a base that is still a different snapshot.

**Pinned inputs.** Base `origin/main` [`1e5286e`](https://github.com/annrey/Preview-Traceability/commit/1e5286ec427a99599d06717991030a7e1e93527f). Implementation [`8b25101`](https://github.com/annrey/Preview-Traceability/commit/8b251016f1855c6998de50c951ceece22f7ca9af). The checks below were run on that implementation before this receipt line was added. Synthetic demo bundle only. No H5GAME scan.

## Checks

| Check | Result |
| --- | --- |
| A base stays with the object that chose it | **Verified.** `decideCompareBase` returns `applies` for `target:start` and snapshot `v1`. |
| A different object clears the base even when its id equals the old snapshot id | **Verified, negative.** Selected object `v1` with stored base `v1` returns `clearedForDifferentObject` and an empty base. |
| The same object drops a base that is no longer another snapshot | **Verified.** Base `v1` with other snapshots `['v3']` returns `inactive`. |
| Browser: choosing v1 for Assembly Workbench shows Before / After | **Verified.** Vite at `http://127.0.0.1:5173/`, Chrome viewport 1280×800, demo bundle. Inspector select value `v1` and `.compare-view` present. |
| Browser: switching to 2D Logic keeps that comparison | **Verified, negative.** Same object `target:hero`, select still `v1`, comparison still shown. |
| Browser: selecting Auto-assemble clears the comparison | **Verified.** Select value empty, `.compare-view` absent, own record shown. Returning to Assembly Workbench does not restore v1. |
| Browser: 3D Space compare stays on v1 after the object changes | **Verified.** `#space-compare` remained `v1` while the inspector compare was empty. |
| Product prototype versus the format toolbar and the space HUD at 1280×800 | **Verified, no overlap.** Prototype top was 153px, below the HUD bottom at 143px. Not changed. |
| Path query versus the Nodes drawer and inspector at 1280×800 | **Verified, no overlap.** Path panel left 342, nodes right 326, inspector left 904, path right 888. The existing `:has` rules on main already do this. Not changed. |
| Web suite and typecheck | **Verified.** `npm test` in `web/`: 85 passed. `npx tsc --noEmit` passed. |
| Rust `cargo test` and clippy | **Not run.** This change does not touch Rust. |
| Hover on 3D canvas sprites, one-edge confirm, finding colors, confirm-button CSS | **Not changed.** Hover and one-edge confirm are open pull requests #64 and #63. Finding colors and the path-panel offset are already on main. |
| v1.0, a release tag, human timing, or an independent-project run | **Not done.** |
