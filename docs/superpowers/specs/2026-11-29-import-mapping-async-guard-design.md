# Import mapping basis and stale async error guard design

## Goal

Make imported record-to-object mappings auditable without changing their trust level, and make stale asynchronous path-query failures unable to overwrite newer UI state.

## Approved scope

1. Import reports keep the existing `objectId` compatibility field. When one or more sidecar keys match a record, the record also carries optional `mapping` metadata:
   - `objectId`: the winning object, same as the compatibility field;
   - `basis`: the first/highest-precedence matched key `{key,kind,objectId}`;
   - `candidates`: every matched key in existing precedence order;
   - `conflicts`: matched non-winning keys whose object differs from the winner;
   - `target`: `{status:"unverified"}` by default, or `{status:"present"|"missing",snapshot}` when explicit target validation is requested;
   - `confirmation`: always `"unconfirmed"` because sidecar mapping is reviewer input, not verified structure.
2. `import` accepts optional paired flags `--bundle <bundle.json> --snapshot <snapshot-id>`. Both must be supplied together. The bundle is read and schema-validated; a missing snapshot fails the import. An object absent from that snapshot does not fail import, but its mapping target is `missing` and the association remains unconfirmed.
3. `createPathQuery` gates failures by the same ticket as successes. A failure from a superseded or invalidated request is rethrown as an `AbortError`-named error with the original error as `cause`; a current failure remains unchanged.

## Out of scope

- No automatic confirmation, bulk confirmation, or mutation of target bundles.
- No target execution, instrumentation, or modification.
- No sidecar schema v2 migration.
- No browser reproduction requirement beyond unit-level async regression coverage in this slice.

## Evidence and negative cases

- precise record match beats a broader line fallback, while the fallback target appears in `conflicts`;
- broader fallbacks remain `unconfirmed`;
- target validation reports `present` and `missing` distinctly;
- missing target snapshot fails the import rather than silently verifying;
- stale failure after a newer success becomes an abort-shaped rejection and does not call the consumer;
- stale failure after invalidation is abort-shaped;
- current failure remains the original error;
- existing import ids/report compatibility and path success behavior remain unchanged.

## Verification

- `cargo test --locked`
- `cargo clippy --locked --all-targets -- -D warnings`
- `cargo build --locked`
- `npm --prefix web test`
- `npm --prefix web run build`
- `node tests/cli-output-envelope.mjs`
- `node tests/cli-http-parity.mjs`
- `node tests/candidate-mapping-acceptance.mjs`
