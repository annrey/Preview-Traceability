# CLI output contract

The `preview-provenance` batch commands print exactly one JSON document to stdout by default. This contract is versioned with `schemaVersion: 1`; consumers must match on `status`, `command`, and `error.code`, not on human-readable messages or key order.

## Success

```json
{
  "schemaVersion": 1,
  "status": "success",
  "command": "validate",
  "result": {
    "status": "valid",
    "schema": {
      "inputVersion": "1",
      "compatibility": "legacy-v1",
      "currentVersion": "1.0.0"
    }
  }
}
```

`warnings` is an optional top-level string array. Scan warnings are structured there in envelope mode and do not appear as human-readable stderr.

`validate` reports bundle schema compatibility in `result.schema`: integer `1` is `legacy-v1`, canonical `"1.0.0"` is `current`, and a later stable major-1 release is `compatible-newer`. `scan` writes canonical `"schemaVersion": "1.0.0"`. `migrate <input-bundle> <output-bundle>` converts a legacy integer-`1` bundle to canonical semver without semantic changes by replacing only the version-marker bytes, preserving additive fields, unrelated formatting, and high-precision numeric lexemes. New output files are private (0600 on Unix), cannot overwrite existing files, and are removed if a write error occurs. The command fails with `invalid_input` for already-semver input, `invalid_bundle` for unsupported or malformed schema/input, `input_too_large` when the migrated bytes would cross the readable ceiling, and `conflict` when the output already exists.

Query commands keep their existing result document inside `result`; HTTP parity compares the HTTP JSON with that unwrapped value. `serve` startup prints a success envelope whose result contains `status`, `url`, `mode`, and `bundleSha256`, then keeps serving.

`import` keeps the compatibility `objectId` for the winning sidecar match and may add `record.mapping` with `basis`, ordered `candidates`, non-winning `conflicts`, `target`, and `confirmation`. Sidecar-derived mappings are always `confirmation: "unconfirmed"`; `target.status` is `unverified` unless optional paired `--bundle`/`--snapshot` arguments validate membership in that snapshot as `present` or `missing`, with `target.bundleSha256` identifying the exact bytes checked. A malformed target bundle is `invalid_bundle`, a missing target snapshot is `invalid_input`, and an oversized target bundle is `input_too_large`.

## Failure

```json
{
  "schemaVersion": 1,
  "status": "error",
  "command": "review",
  "error": {
    "code": "bundle_digest_mismatch",
    "message": "finding was exported against a different bundle"
  }
}
```

A failing command exits nonzero and still prints the envelope to stdout. `error.details` is optional structured context. `check-mapping-proof` uses `check_failed` when evaluation completed but the proof failed; the complete proof report is in `error.details.report`.

Stable codes are: `invalid_usage`, `invalid_input`, `input_unreadable`, `input_too_large`, `write_failed`, `invalid_bundle`, `invalid_finding`, `anchor_not_found`, `bundle_digest_mismatch`, `invalid_query`, `missing_snapshot`, `missing_object`, `snapshot_not_found`, `object_not_found`, `conflict`, `unavailable`, `check_failed`, and `operation_failed`. Messages are explanatory but not contractual.

## Legacy escape

`preview-provenance --output-format legacy <command> ...` preserves the pre-envelope success shape closely enough for migration: JSON commands print the unwrapped result, `validate` prints `Valid bundle`, scan warnings go to stderr, and `serve` prints `Preview available at ...`. The global flag must appear before the command. `map-candidates --format bundle|summary` remains a separate command-specific option.

The legacy escape is a migration aid, not a second stable machine contract. New automation should consume the default envelope.
