# Hover shows a recorded anchor

**Outcome:** Moving over a node names only a source anchor the bundle already stores. A node with `codeLinks` shows `path :: symbol`. A node with only a `source` label shows that label. A node with neither says no source anchor is recorded. The tip does not open a file, change the selection, or call the link confirmed.

**Pinned inputs:** Implementation [`a8c05b1`](https://github.com/annrey/Preview-Traceability/commit/a8c05b1) on `cursor/hover-anchor-f430`, based on [`1e5286e`](https://github.com/annrey/Preview-Traceability/commit/1e5286e). The browser check served `examples/start-control.bundle.json`. Repositories under 3,000 stars were not opened for implementation; the hover idea came from their public descriptions.

## Checks

| Check | Result |
| --- | --- |
| A recorded code link is named | **Verified, browser.** Hovering Launcher service showed `Recorded anchor, not a confirmed call: src/launcher.ts :: startInstance`. |
| A node without an anchor stays absent | **Verified, browser.** Hovering Start showed `No source anchor recorded`. |
| Hover does not select or confirm | **Verified.** The selected object stayed Start. No editor opened. The wording does not say confirmed. |
| A fourth code link is not dumped into the tip | **Verified, function level.** Four links show three paths and a count, not the fourth path. |
| A plain source label is the fallback | **Verified, function level.** `source: src/pricing.rs :: price` is labeled a recorded source label. |

Web tests: 85 passed, including the hover wording test.
