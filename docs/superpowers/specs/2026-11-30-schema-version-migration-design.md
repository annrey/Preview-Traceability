# Bundle schema version migration design

## Goal

Give the bundle schema an explicit semver compatibility contract and a demonstrated, safe migration path while preserving every existing integer-`1` bundle.

## Approved scope

1. Canonical bundle schema version is the release semver string `"1.0.0"`.
2. Integer `schemaVersion: 1` is a permanent legacy v1 spelling and remains readable. It is structurally identical to `"1.0.0"` in this first migration.
3. Release semver strings with major version 1 are readable. `"1.0.0"` is `current`; later stable `1.x.y` releases are `compatible-newer` because minor/patch changes must remain additive or non-breaking. Pre-release schema versions and other major versions are unsupported.
4. `validate` keeps legacy text output unchanged but its envelope result gains additive schema metadata: input spelling, compatibility (`legacy-v1`, `current`, or `compatible-newer`), and current version.
5. `scan` writes `"schemaVersion": "1.0.0"`. Existing examples may remain integer `1` as legacy fixtures. Other versioned documents (finding, receipt, import report, store envelope, CLI envelope) are out of scope.
6. New command: `preview-provenance migrate <input-bundle> <output-bundle>`. It accepts a structurally valid legacy integer-`1` bundle, rejects duplicate object keys, preserves all fields semantically including unknown fields, changes only the version marker to `"1.0.0"` by replacing that value span in the original bytes (preserving all other data and formatting exactly, including high-precision numeric lexemes), validates the migrated bytes, and writes to a new output path with private permissions. It never overwrites an existing output and removes a partial new output after a write error. Already-semver inputs are `invalid_input`; unsupported schema versions remain `invalid_bundle`; existing output is `conflict`.

## Out of scope

- No semantic bundle schema change beyond the version marker.
- No migration of findings, receipts, import reports, ledgers, scan metadata policy, or CLI envelope versions.
- No target execution, instrumentation, or modification.
- No automatic confirmation or bulk confirmation.

## Evidence and negative cases

- integer `1` validates as `legacy-v1`; `"1.0.0"` validates as `current`; `"1.1.0"` validates as `compatible-newer`;
- major 2, malformed semver, and pre-release versions fail distinctly;
- unknown additive bundle/node/edge fields survive migration semantically;
- duplicate object keys fail migration rather than collapsing;
- existing output path fails as `conflict` and is not overwritten;
- migrated output readback validates as `current`;
- scan emits the canonical semver and existing integer-`1` examples still validate.

## Verification

- `cargo test --locked`
- `cargo clippy --locked --all-targets -- -D warnings`
- `cargo build --locked`
- `npm --prefix web test`
- `npm --prefix web run build`
- `node tests/cli-output-envelope.mjs`
- `node tests/cli-http-parity.mjs`
- `node tests/candidate-mapping-acceptance.mjs`
