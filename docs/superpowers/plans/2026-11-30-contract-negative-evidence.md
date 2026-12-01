# Shared contract negative-case evidence implementation plan

## Task 1: executable evidence harness

Add `tests/contract-negative-evidence.mjs`.

- Use `web/src/compare.ts` and `web/src/views/compare-panel.ts` through Node type stripping for the relation/check distinctions.
- Use the built CLI against synthetic temporary fixtures for source, digest, and schema distinctions.
- Assert the negative outcomes internally; print one JSON document on stdout when all pass.
- Keep fixtures temporary and synthetic; do not execute target code.

Verification: run the harness against the debug binary. It must print `status: "verified"` and all six case entries.

## Task 2: committed evidence artifact and references

- Capture the harness JSON into `docs/reviews/2026-11-30-contract-negative-evidence.json`.
- Update `docs/rpd.md` so V3 references the shared artifact instead of saying the evidence is only locally scattered.
- Update any contract documentation index needed for discoverability.

Verification: artifact is valid JSON and its case names match the RPD negative-case list.

## Task 3: CI wiring

Add the harness to the existing Rust CI job after `cargo build --locked`, with Node 22 available because the harness imports TypeScript modules directly. CI must compare fresh output with the committed artifact so fixture or behavior drift cannot leave stale evidence looking current.

Verification: CI job definition runs `node --disable-warning=ExperimentalWarning --experimental-strip-types tests/contract-negative-evidence.mjs` after the binary exists and byte-compares the result with the committed JSON artifact.

## Task 4: full verification and PR

Run:

- `cargo test --locked`
- `cargo clippy --locked --all-targets -- -D warnings`
- `cargo build --locked`
- `node tests/contract-negative-evidence.mjs` with type stripping
- `node tests/cli-output-envelope.mjs`
- `node tests/cli-http-parity.mjs`
- `node tests/candidate-mapping-acceptance.mjs`
- `npm --prefix web test -- --run`
- `npm --prefix web run build`

Create the PR with stepwise verification and a negative-case row. Address CI and Devin Review findings without merging unless explicitly instructed.
