# Portable release asset resolution design

## Outcome

Make the workbench runnable as a portable package outside the source checkout, and prove that with a repeatable synthetic smoke harness. The first V5 implementation slice should:

1. resolve frontend assets relative to the executable in release/portable use;
2. keep the existing source-checkout asset path only as a debug/development fallback;
3. fail closed with a machine-readable `assets_unavailable` error when no usable `web/dist` exists;
4. provide one package script that creates a portable directory containing the binary, `web/dist`, the synthetic demo bundle, and the synthetic demo finding;
5. prove launch, frontend asset readback, `/api/bundle` readback, finding save, restart, and finding readback from a temporary directory outside the checkout with an isolated `PREVIEW_TRACEABILITY_HOME`.

This slice does not claim the whole V5 gate. It establishes the minimum portability contract needed before release tags, upgrade/rollback, platform coverage, and final release-candidate browser evidence.

## Allowed side effects

- add focused asset-resolution code in the Rust server;
- add `scripts/package-portable.sh`;
- add `tests/portable-release-smoke.mjs`;
- update CI only if the smoke cost is acceptable for the existing pipeline;
- update README/RPD wording to describe the portable-package contract and the remaining V5 gaps;
- add focused unit/integration tests for asset resolution and startup failure behavior.

## Evidence required

- a packaged release/debug binary launched outside the source checkout serves `/` from the copied `web/dist`, not the checkout path;
- `GET /api/bundle` returns HTTP 200, the exact synthetic demo bundle digest, and the expected mode header;
- posting `examples/demo.finding.json` returns `status: "saved"` and a stable finding ID;
- after killing and restarting the same binary with the same `PREVIEW_TRACEABILITY_HOME`, `GET /api/findings/{id}` returns the same finding with original bundle availability visible;
- removing the adjacent `web/dist` makes startup fail with `error.code: "assets_unavailable"` rather than silently serving a broken UI;
- existing Rust, web, CLI envelope, CLI/HTTP parity, candidate acceptance, clippy, and build checks remain green;
- the PR body pins the tested revision and distinguishes smoke evidence from full release qualification.

## Negative case

A broken portable package must not look successful because the compiler-embedded source-checkout path still exists. Release/portable resolution therefore must not fall back to `CARGO_MANIFEST_DIR`; that fallback is debug-only. A missing adjacent asset directory must produce `assets_unavailable`, not an HTTP server that returns 404s for the UI.

## Proposed package layout

```text
preview-provenance-<version>-<platform>/
  preview-provenance
  web/dist/...
  examples/demo.bundle.json
  examples/demo.finding.json
```

The smoke harness copies this directory to a fresh operating-system temporary directory before launching it. It sets `PREVIEW_TRACEABILITY_HOME` to another temporary directory so persistence evidence cannot depend on the developer's normal local store.

## Interfaces

Asset resolution is isolated in a small module:

```rust
pub fn resolve_web_dist(exe_dir: &Path, dev_root: Option<&Path>) -> Option<PathBuf>
pub fn web_dist_dir() -> Result<PathBuf, String>
```

`resolve_web_dist` prefers `<exe_dir>/web/dist` when it is a directory. `dev_root` is supplied only for debug builds, so development keeps working from the source checkout while release/portable binaries do not silently depend on it. `web_dist_dir` discovers the executable directory and returns a concise error string when neither location is usable.

`serve` resolves assets before binding the listener, maps failure to `cli_error("assets_unavailable", ...)`, and passes the resolved path to `ServeDir`.

## Deliberately out of scope

- embedding frontend assets into a single binary;
- GitHub release tags, signing, notarization, download pages, or release notes;
- upgrade and rollback automation;
- promised-platform matrix coverage;
- browser end-to-end release-candidate evidence;
- human fresh-reviewer timing or independent real-project proof;
- target execution, instrumentation, or modification;
- automatic confirmation of candidate mappings.
