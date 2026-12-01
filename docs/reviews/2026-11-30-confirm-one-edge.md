# Confirm one served link

**Outcome:** While `serve <bundle.json>` is open, the Links tab can confirm one unconfirmed edge in the current snapshot. The served file is rewritten, `inferred` stays true, and the built-in demo cannot be confirmed from the browser.

**Pinned inputs:** Implementation [`083e75b`](https://github.com/annrey/Preview-Traceability/commit/083e75b) on `cursor/confirm-one-edge-f430`, based on [`1e5286e`](https://github.com/annrey/Preview-Traceability/commit/1e5286e). The browser check used a temporary three-node bundle at `/tmp/pt-confirm-bundle.json`, not a repository example.

## Checks

| Check | Result |
| --- | --- |
| One edge is confirmed and the other stays open | **Verified.** Confirming `module:a.ts` dependsOn `module:b.ts` wrote `confirmation.state` `confirmed` and `sinceVersion` `scan`, with `inferred` true. `module:a.ts` → `module:c.ts` has no confirmation. A second confirmation of the same edge is an error. |
| The browser shows the decision before writing | **Verified.** The dialog named the snapshot, both endpoints, and the relation. After reload, beta read `dependsOn · confirmed` and gamma still offered Confirm this link. |
| The built-in demo is not writable | **Verified, negative.** `GET /api/bundle` on the default server sent `x-bundle-writable: false`. `POST /api/confirm-edge` returned 403. |
| Digest change | **Observed.** The response and the header carry the new SHA-256. A finding saved before the write stays bound to the earlier bytes. |

`cargo test --locked`: 191 passed. `cargo clippy --locked --all-targets -- -D warnings` passed. Web tests: 84 passed.
