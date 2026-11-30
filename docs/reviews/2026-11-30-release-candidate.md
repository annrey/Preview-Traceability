# Release candidate, not v1.0

**Outcome:** A copied portable package can review a synthetic ready finding, reject a digest mismatch, read the finding back after restart and after the package directory is replaced, and leave an unresolved link unresolved. The browser shows the comparison wording the RPD names. v1.0 stays on hold.

**Pinned inputs:** Implementation [`e94345c`](https://github.com/annrey/Preview-Traceability/commit/e94345c4f8d577bbede5763e16bcf8b230b19049) on `cursor/release-candidate-f430`, based on [`72d74d7`](https://github.com/annrey/Preview-Traceability/commit/72d74d7). Package profile `debug`, version `0.1.0`, Linux x86_64. Synthetic fixtures only: `examples/captured-orders.bundle.json`, `examples/start-control.bundle.json`, `examples/parity.bundle.json`. The Start control fixture gained two synthetic evidence notes so the browser can show a record with no check and an unresolved candidate. No H5GAME files were used.

**Allowed side effects:** a second harness, those two fixture notes, path-panel placement when the drawers are open, and readable finding controls. No release tag. No change to confirmation rules.

## Checks

| Check | Result |
| --- | --- |
| Ready review on the packaged binary | **Verified.** `review` of a finding for `target:review-ready` returned that object, `bundleVerification` `verified`, and `laterReproduction.status` `notSupplied`. |
| Draft is a different object | **Verified, negative.** The same command for `target:review-draft` returned the draft object and not the ready object. |
| Digest mismatch | **Verified, negative.** A finding whose `bundleSha256` is 64 zeroes exits 1 with `error.code` `bundle_digest_mismatch`. |
| Restart readback | **Verified.** After stopping the server, the same package and `PREVIEW_TRACEABILITY_HOME` returned the ready finding, the same digest, `originalBundleAvailable` true, and `laterReproduction.status` `notSupplied`. The restart is not a new original run. |
| Package replacement | **Verified.** A second copy of the package, with the same home directory, returned the same finding and digest. This is not an installer or a signed upgrade. |
| Unresolved parity edge | **Verified.** Packaged `inspect` of `target:checkout` in `parity-v1` still has `confirmation.state` `unresolved` on the `calls` edge. The browser Links tab showed `calls · unresolved` and did not label it confirmed. |
| One-hop calls query | **Verified.** Packaged `path` from `target:start-control` to `service:launcher` is `no_path`. In the browser, with both drawers open, Find path showed “No direct call found (1 hop).” |
| Comparison wording | **Verified, browser.** On the Start control compared with v1: “No check recorded.”, “Not run”, “candidate association — unconfirmed”, and “(unresolved — unconfirmed)”. The selected id stayed `target:start-control`. Process identity probe compared with v1 said the object is not present in that snapshot and that no counterpart is guessed. |
| Ready hotspot save | **Verified, browser.** The lower Review region saved `captured-orders-v1 / target:review-ready`. The detail said the original bundle was archived and later reproduction was `notSupplied`. |
| Existing portable launch smoke | **Verified.** `node tests/portable-release-smoke.mjs` matched `docs/reviews/2026-11-30-portable-smoke.json`. The new harness writes `/tmp/portable-review-handoff.json` and does not replace that file. |
| Unfamiliar reviewer timing, independent project, signing, other operating systems | **Not run.** |

The harness is `tests/portable-review-handoff.mjs`. Its machine receipt was written to `/tmp/portable-review-handoff.json` and is not part of the repository.
