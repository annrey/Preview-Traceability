# Portable release asset resolution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a packaged workbench binary serve its frontend and persist/read back synthetic findings outside the source checkout, with a failing negative case for missing assets.

**Architecture:** Isolate asset and default-demo discovery in `src/assets.rs`; portable binaries prefer executable-adjacent files, while debug builds retain the source-checkout fallback only when the executable still runs inside the checkout's `target` tree. A shell package script creates a portable directory, and a Node smoke harness copies that directory outside the checkout, launches it with an isolated store, performs HTTP readbacks, restarts it, and verifies persistence.

**Tech Stack:** Rust/Axum/tower-http, shell, Node.js 22 built-in fetch/test assertions, existing synthetic demo bundle/finding.

**Spec:** `docs/superpowers/specs/2026-11-30-portable-release-design.md`

## Global Constraints

- Never execute, instrument, or modify a target project; smoke uses only `examples/demo.bundle.json` and `examples/demo.finding.json` synthetic material.
- Scan/candidate edges remain `inferred`; this slice does not change mapping semantics.
- CLI failures remain machine-readable under the unified envelope.
- Release/portable asset and demo-bundle resolution must not silently use `CARGO_MANIFEST_DIR`; the debug fallback is disabled once the executable is copied outside the checkout `target` tree.
- Do not commit real project artifacts, credentials, generated packages, or local finding stores.
- Node commands use `--disable-warning=ExperimentalWarning` only when TypeScript stripping is needed; the smoke harness itself is plain `.mjs`.

## Review Focus

1. A portable package missing `web/dist` must fail before binding the listener; covered by Task 4 negative smoke.
2. A copied package must not depend on the original checkout; covered by Task 4 running from an OS temporary copy, with the debug fallback disabled outside the checkout `target` tree.
3. Restart persistence must use the caller-isolated store rather than the developer store; covered by Task 4 with `PREVIEW_TRACEABILITY_HOME`.
4. A package with stale or wrong frontend assets must not be mistaken for API success; covered by Task 4 checking `/` content separately from `/api/bundle`.
5. Package output must not overwrite unrelated files; covered by Task 3 creating a fresh deterministic `target/portable` subdirectory and refusing a nonempty destination unless it is the script-owned prior output.

---

### Task 1: Asset resolution module

**Files:**
- Create: `src/assets.rs`
- Modify: `src/main.rs` module declarations and unit-test imports

**Interfaces:**
- Produces:
  - `pub fn resolve_web_dist(exe_dir: &Path, dev_root: Option<&Path>) -> Option<PathBuf>`
  - `pub fn web_dist_dir() -> Result<PathBuf, String>`
  - `pub fn resolve_demo_bundle(exe_dir: &Path, dev_root: Option<&Path>) -> Option<PathBuf>`
  - `pub fn demo_bundle_path() -> PathBuf`
- Consumes: no prior-task interfaces.

- [ ] **Step 1: Write failing unit tests in `src/assets.rs`**

Test names and assertions:

```rust
#[test]
fn resolve_web_dist_prefers_executable_adjacent_assets()

#[test]
fn resolve_web_dist_uses_dev_root_only_when_packaged_assets_are_absent()

#[test]
fn resolve_web_dist_returns_none_when_neither_asset_tree_exists()

#[test]
fn resolve_web_dist_rejects_asset_directory_without_index_html()

#[test]
fn resolve_demo_bundle_prefers_executable_adjacent_demo()
```

Each web test creates temporary directories and writes `index.html` into any `web/dist` that should count as usable. The first test creates both candidate trees and expects the executable-adjacent one. The `index_html` test creates a `web/dist` directory without `index.html` and expects `None`. The demo test creates both demo copies and expects the executable-adjacent one.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test assets::tests --locked`
Expected: FAIL because `src/assets.rs` does not exist or the functions are undefined.

- [ ] **Step 3: Implement `src/assets.rs`**

Implement exact signatures:

```rust
use std::path::{Path, PathBuf};

pub fn resolve_web_dist(exe_dir: &Path, dev_root: Option<&Path>) -> Option<PathBuf>;
pub fn web_dist_dir() -> Result<PathBuf, String>;
pub fn resolve_demo_bundle(exe_dir: &Path, dev_root: Option<&Path>) -> Option<PathBuf>;
pub fn demo_bundle_path() -> PathBuf;
```

`resolve_web_dist` returns `<exe_dir>/web/dist` first if it is a directory containing `index.html`, otherwise `<dev_root>/web/dist` if supplied and usable by the same rule. `resolve_demo_bundle` applies the same preference to `examples/demo.bundle.json`. Both helper functions use `std::env::current_exe()`, require a parent directory, and supply `Some(Path::new(env!("CARGO_MANIFEST_DIR")))` only when `cfg!(debug_assertions)` is true and the executable path is under `<CARGO_MANIFEST_DIR>/target`; copied debug binaries and release binaries pass `None`. `web_dist_dir` returns `Err("portable web assets are unavailable: expected web/dist with index.html beside the executable".into())` when unresolved. `demo_bundle_path` returns the resolved demo path, or the executable-adjacent demo path when neither copy exists so the read error names the portable location.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test assets::tests --locked`
Expected: PASS, including the exact path assertions.

- [ ] **Step 5: Commit**

```bash
git add src/assets.rs src/main.rs
git commit -m "isolate portable runtime file resolution"
```

### Task 2: Serve from resolved assets and fail closed

**Files:**
- Modify: `src/main.rs` near `serve` and the serve call site
- Test: `tests/cli-output-envelope.mjs`

**Interfaces:**
- Consumes: `assets::web_dist_dir() -> Result<PathBuf, String>` and `assets::demo_bundle_path() -> PathBuf` from Task 1.
- Produces: CLI error code `assets_unavailable` when startup cannot resolve frontend assets.

- [ ] **Step 1: Write the failing CLI envelope test**

Add a test case in `tests/cli-output-envelope.mjs` that runs the debug binary with the executable copied to a temporary directory that has no `web/dist`, using the synthetic demo bundle copied beside it. Assert:

```js
assert.equal(proc.status, 1);
assert.equal(envelope.error.code, 'assets_unavailable');
assert.equal(envelope.status, 'error');
```

Use a helper that copies the binary rather than invoking it in the target directory, so the executable-adjacent lookup is actually exercised.

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/cli-output-envelope.mjs`
Expected: FAIL because the server still uses the compile-time checkout path or because the error code is missing.

- [ ] **Step 3: Modify startup wiring**

In `src/main.rs`:

- add `mod assets;`;
- remove the `root` parameter from `serve` if it is used only for assets;
- at the start of `serve`, call `assets::web_dist_dir().map_err(|message| cli_error("assets_unavailable", message))?`;
- pass that resolved directory to `ServeDir::new(...)`;
- replace the compile-time default `root.join("examples/demo.bundle.json")` with `assets::demo_bundle_path()` so a copied package's no-argument launch uses its own `examples/demo.bundle.json` rather than the checkout.

Do not change the loopback guard, API routes, CLI envelope shape, or persistence semantics.

- [ ] **Step 4: Run focused tests**

Run: `npm --prefix web ci`
Expected: TypeScript and Vite are installed on a fresh checkout.

Run: `npm --prefix web run build`
Expected: the development fallback asset tree exists before server-backed CLI tests.

Run: `node tests/cli-output-envelope.mjs`
Expected: PASS.

Run: `cargo test --locked`
Expected: all Rust tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/main.rs src/assets.rs tests/cli-output-envelope.mjs
git commit -m "resolve portable web assets before serving"
```

### Task 3: Portable package script

**Files:**
- Create: `scripts/package-portable.sh`
- Modify: `.gitignore` if `target/portable` is not already ignored through `target/`

**Interfaces:**
- Consumes: release/debug binary at `target/<profile>/preview-provenance`; built frontend at `web/dist`; synthetic examples.
- Produces: `target/portable/preview-provenance-<version>-<platform>/` containing the layout fixed by the spec.

- [ ] **Step 1: Write a shell dry-run/negative test**

Create temporary test coverage in the smoke harness or a small shell check that runs `scripts/package-portable.sh` with a missing binary and expects a nonzero exit naming the missing build artifact. This test should fail before implementation because the script does not exist.

- [ ] **Step 2: Implement `scripts/package-portable.sh`**

Required behavior:

```sh
#!/bin/sh
set -eu
PROFILE="${PROFILE:-release}"
```

- validate `target/$PROFILE/preview-provenance`, `web/dist`, `examples/demo.bundle.json`, and `examples/demo.finding.json` exist;
- read version from `Cargo.toml` or accept `VERSION` env override;
- create `target/portable/preview-provenance-<version>-<os>-<arch>` fresh;
- copy the binary, `web/dist`, and the two synthetic examples into the spec layout;
- print the package directory path;
- do not copy `target/`, local stores, candidate model caches, or real project artifacts.

Make it executable.

- [ ] **Step 3: Run package script in debug profile**

Run:

```sh
cargo build --locked
npm --prefix web run build
PROFILE=debug scripts/package-portable.sh
```

Expected: exit 0 and print a directory containing the exact four spec layout entries.

- [ ] **Step 4: Commit**

```bash
git add scripts/package-portable.sh .gitignore
git commit -m "add portable package script"
```

### Task 4: Outside-checkout smoke harness

**Files:**
- Create: `tests/portable-release-smoke.mjs`

**Interfaces:**
- Consumes: package directory printed by `scripts/package-portable.sh`; server CLI envelope `result.url`; HTTP APIs `/`, `/api/bundle`, `/api/findings`, `/api/findings/{id}`.
- Produces: machine-readable JSON report on stdout:

```json
{
  "schemaVersion": 1,
  "status": "verified",
  "checks": {}
}
```

- [ ] **Step 1: Write failing smoke harness**

Implement `tests/portable-release-smoke.mjs` with these named checks:

- `outsideCheckoutLaunch`: copy the package directory with `fs.cpSync(..., { recursive: true })` into `fs.mkdtempSync(join(os.tmpdir(), 'preview-portable-'))`; run the copied binary from that copy with no CLI arguments, so the default demo path is part of the evidence.
- `frontendAssetReadback`: `GET /` returns 200, the HTML contains `<div id="app">`, does not reference `/src/main.ts`, and contains a built script reference matching `/src="(\/assets\/[^"]+\.js)"/`; fetch that referenced asset and expect HTTP 200 with JavaScript content.
- `bundleReadback`: before launch, the harness appends trailing JSON whitespace to the copied `examples/demo.bundle.json`, recomputes its SHA-256, and rewrites the copied `examples/demo.finding.json` anchor digest to that new byte digest. This makes the copied demo byte-distinct from the checkout demo without changing JSON semantics. `GET /api/bundle` must return 200, header `x-bundle-sha256` equal to the recomputed copied-file digest, and `x-preview-mode: assembly-demo` for the packaged no-argument launch; reading the checkout copy cannot satisfy this digest.
- `findingSave`: POST the copied `examples/demo.finding.json` as `application/json`; expect `status: "saved"` and a 64-hex `findingId`.
- `restartReadback`: kill the first process, start the same copied binary again with the same `PREVIEW_TRACEABILITY_HOME`, then `GET /api/findings/{findingId}`; expect the same finding anchor and `meta.originalBundleAvailable: true`.
- `missingAssetsFailClosed`: copy the package, delete its `web/dist`, run the binary, expect exit status 1 and JSON envelope `error.code: "assets_unavailable"`.

Set `PREVIEW_TRACEABILITY_HOME` to a separate temporary directory and choose a free loopback port through `PORT`. Because the CLI envelope is pretty-printed multiline JSON, the readiness helper must accumulate stdout after each chunk and retry `JSON.parse(buffer)` until the complete envelope parses, then read `result.url`; fail if no complete envelope arrives within 10 seconds. Always kill child processes in `finally`.

- [ ] **Step 2: Run smoke to verify initial failure before implementation wiring**

Run:

```sh
PROFILE=debug scripts/package-portable.sh
node tests/portable-release-smoke.mjs "$(cat target/portable/latest-path 2>/dev/null || true)"
```

Expected before Tasks 1-3 are complete: FAIL because the package path/script or correct asset behavior is missing. After Tasks 1-3, the harness is the verification command rather than a red test.

- [ ] **Step 3: Make package path consumption deterministic**

If the shell script does not already do so, have it write the final package directory to `target/portable/latest-path`. The smoke harness accepts either a command-line package directory or reads `target/portable/latest-path` by default.

- [ ] **Step 4: Run smoke green**

Run:

```sh
cargo build --locked
npm --prefix web run build
PROFILE=debug scripts/package-portable.sh
node tests/portable-release-smoke.mjs
```

Expected: exit 0 and JSON `status: "verified"` with all six checks true. This uses debug intentionally for fast CI; release qualification remains out of scope.

- [ ] **Step 5: Commit**

```bash
git add tests/portable-release-smoke.mjs scripts/package-portable.sh
git commit -m "prove portable package outside checkout"
```

### Task 5: CI/docs integration and RPD status

**Files:**
- Modify: `.github/workflows/ci.yml`
- Modify: `README.md`
- Modify: `docs/rpd.md`
- Create: `docs/reviews/YYYY-MM-DD-portable-smoke.json` only if the smoke output is stable enough to byte-compare; otherwise document why it is run fresh without a committed artifact.

**Interfaces:**
- Consumes: Task 4 smoke harness.
- Produces: discoverable portable package command and honest V5 partial status.

- [ ] **Step 1: Decide CI placement**

Measure one local debug smoke run. Before any server-backed Rust CLI check (`cli-output-envelope`, `cli-http-parity`, or portable smoke), the Rust CI job must install/build the frontend (`npm --prefix web ci` then `npm --prefix web run build`) because clean checkouts do not contain `web/dist`. If total added CI time is under five minutes, add the portable smoke after that frontend build using `PROFILE=debug`; otherwise keep the smoke as documented local evidence and do not add a slow CI step. Record the decision in the PR body.

- [ ] **Step 2: Update README**

Document the development path and the portable package path separately:

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --release --locked
scripts/package-portable.sh
```

State that the generated package is a local portable package, not yet a signed/tagged release.

- [ ] **Step 3: Update RPD**

Change V5 at most to **Partial** for this slice only if the smoke evidence passes. Keep release tags, upgrade/rollback, platform coverage, and final release-candidate browser evidence explicitly open. Do not claim v1.0 readiness.

- [ ] **Step 4: Run full verification**

Run:

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo build --locked
npm --prefix web ci
npm --prefix web run build
node tests/cli-output-envelope.mjs
node tests/cli-http-parity.mjs
node tests/candidate-mapping-acceptance.mjs
node --disable-warning=ExperimentalWarning --experimental-strip-types tests/contract-negative-evidence.mjs > /tmp/contract-negative-evidence.json
cmp docs/reviews/2026-11-30-contract-negative-evidence.json /tmp/contract-negative-evidence.json
npm --prefix web test -- --run
PROFILE=debug scripts/package-portable.sh
node tests/portable-release-smoke.mjs
```

Expected: every command exits 0.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/ci.yml README.md docs/rpd.md docs/reviews tests scripts src
git commit -m "document portable release evidence"
```

## Self-review notes

- Spec coverage: asset resolution, fail-closed startup, package script, outside-checkout launch, API/frontend readback, persistence restart, missing-asset negative case, docs/RPD status are each assigned to a task.
- Type consistency: `resolve_web_dist`, `web_dist_dir`, `assets_unavailable`, `PROFILE`, and `target/portable/latest-path` are the only cross-task names.
- Proportion: implementation details are limited to interfaces, exact assertions, paths, and commands; implementers choose idiomatic bodies.
- Open risk: release builds with embedding/runtime dependencies may be slow. The first smoke uses debug for contract evidence; release-candidate qualification remains a later V5 slice, not hidden inside this one.
