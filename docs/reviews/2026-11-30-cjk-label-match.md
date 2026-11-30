# Two-character Han labels match visible text

**Outcome:** A capture label that is a two-character Han word can match `scan.visibletext`. A two-character Latin label still cannot. The match stays a ranking signal. It does not confirm an edge, and structure alone still stays under the candidate threshold.

**Pinned inputs:** Implementation [`ba1aca6`](https://github.com/annrey/Preview-Traceability/commit/ba1aca6f46ee3d5a32d81f6afc6c83e3e7cf5efa) on `cursor/cjk-label-match-f430`, based on [`72d74d7`](https://github.com/annrey/Preview-Traceability/commit/72d74d7), the squash of [#59](https://github.com/annrey/Preview-Traceability/pull/59). H5GAME sample, read only: `9e08243a81da8bb07ebe0fbd00fdc981a5c5a6b1`. The scan draft stayed under `/tmp`. No H5GAME source or bundle was committed.

**What the sample showed.** The read-only scan was 35 nodes and 101 inferred edges, with one gap, `./index.css=non-module`. Its `scan.visibletext` fields contain two-character Han tokens. The ranker treated every token shorter than three characters as insignificant, so those labels could not overlap a capture of the same word. The committed proof uses the synthetic labels `保存` and `ok`.

**Allowed side effects:** `structural_score` token selection only. No scan output change, no confirmed edges, no change to the 0.35 candidate threshold.

## Checks

| Check | Result |
| --- | --- |
| A two-character Han label matches the module that shows that word | **Verified.** Label `保存` against visible text `保存,取消` records `structure:visibleText` and a positive structural score. |
| The same label does not match a different word | **Verified, negative.** `保存` against visible text `取消` has no `structure:visibleText` field. |
| A two-character Latin label stays insignificant | **Verified, negative.** Label `ok` against visible text `ok` has no `structure:visibleText` field. |
| Structure alone still cannot clear the candidate threshold | **Verified.** The existing threshold test passed. |
| H5GAME gameplay, browser preview, and `map-candidates` with the embedding model | **Not run.** The sample was used to find the token-length gap. Ranking still needs the cached model before a candidate score is produced. |
| Web suite | **Not run.** This change does not touch `web/`. |

`cargo test --locked`: 189 passed. `cargo clippy --locked --all-targets -- -D warnings` passed.
