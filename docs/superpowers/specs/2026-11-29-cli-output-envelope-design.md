# CLI output envelope design

Date: 2026-11-29
Status: approved direction, ready for implementation planning

## Goal

Make CLI success and failure output machine-dependent rather than dependent on Rust's human-readable error chain. The contract must cover every CLI command without weakening the non-invasive mapping boundary or changing the meaning of successful query results.

## Approved decision

Use a **unified CLI output envelope by default**.

Every command prints one JSON document to stdout:

```json
{
  "schemaVersion": 1,
  "status": "success",
  "command": "path",
  "result": {}
}
```

Failures use the same outer contract and exit nonzero. A proof command whose evaluation completes but whose proof fails is also an error envelope (`check_failed`) because the command contract uses a nonzero exit for that outcome:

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

`warnings` is an optional top-level array for non-fatal diagnostics such as skipped scan files. `error.details` is an optional object for structured context that is safe to expose to the local CLI caller.

A temporary explicit legacy mode remains available as a migration escape:

```text
preview-provenance --output-format legacy <command> ...
```

The global output-format flag must appear before the command. `map-candidates --format bundle|summary` remains a command-specific content-format flag and is unaffected.

## Command coverage

The envelope applies to `--help`, `serve` startup output, and every batch command: `validate`, `inspect`, `index`, `impact`, `path`, `review`, `import`, `scan`, `cache-candidate-model`, `map-candidates`, `check-mapping-proof`, `record-candidate-decision`, and `confirm`.

For commands whose legacy success output was already JSON, `result` is that same JSON value. Newly structured legacy-text results are:

- `validate`: `{"status":"valid"}`
- `--help`: `{"usage":"..."}`
- `serve`: `{"status":"listening","url":"http://127.0.0.1:<port>","mode":"...","bundleSha256":"..."}`

`serve` remains a long-running process after printing the listening envelope. Scan warnings move from human-readable stderr into top-level `warnings` in envelope mode; legacy mode preserves the prior stderr warning behavior.

## Initial error-code taxonomy

Codes are stable strings. Messages are human-readable but not contractual. The initial taxonomy is:

| Code | Meaning |
| --- | --- |
| `invalid_usage` | Arguments do not match the command contract, including an unknown output format |
| `invalid_input` | Input is malformed, invalid UTF-8 where text is required, or otherwise cannot be interpreted |
| `input_unreadable` | A required input file cannot be read |
| `input_too_large` | A required input exceeds the documented byte ceiling |
| `write_failed` | An output or ledger write failed; input files were not intentionally modified |
| `invalid_bundle` | Bundle bytes parse but fail bundle validation, or cannot parse as a bundle |
| `invalid_finding` | Finding bytes or fields do not satisfy the finding contract |
| `anchor_not_found` | A finding anchor does not resolve in the selected bundle |
| `bundle_digest_mismatch` | A finding's recorded bundle digest names different bytes |
| `invalid_query` | Query parameters are malformed or outside bounds |
| `missing_snapshot` | Required snapshot input was omitted |
| `missing_object` | Required object input was omitted |
| `snapshot_not_found` | The selected snapshot does not exist |
| `object_not_found` | The selected object does not exist in the selected snapshot |
| `conflict` | The requested operation conflicts with existing state or input identities |
| `unavailable` | A required local cache or service input is unavailable |
| `check_failed` | A proof/check command completed its evaluation and the checked proof failed; the evaluation report is in `error.details.report` |
| `operation_failed` | A classified cause is not yet available; the message carries the human-readable detail |

Unknown or unexpected internal failures must not collapse into success. If no better code exists, they use `operation_failed`.

## Compatibility decision

The user-selected unified envelope is the default output contract. This intentionally changes the default CLI shape for commands that previously emitted raw JSON, plain text, or Rust error chains. `--output-format legacy` is a temporary migration escape, not the long-term contract. Documentation must not claim that legacy stderr remains byte-for-byte stable.

## Approaches considered

- **Focused opt-in JSON for `validate` and `review`:** smaller and safer, but leaves most CLI failures shapeless and does not satisfy the selected unified-envelope direction.
- **Universal error wrapper only:** consistent failures but leaves success shapes inconsistent, especially `validate` and server startup.
- **Unified envelope by default:** chosen. It creates one machine contract for success and failure and allows parity tests to unwrap `result` explicitly.

## Trust and safety constraints

- No target project is executed, instrumented, or modified.
- Scan and candidate edges remain `inferred`; no automatic confirmation or bulk confirmation is introduced.
- `confirm` remains the only command in scope that intentionally mutates a user-selected bundle; its atomic write behavior must remain unchanged.
- `map-candidates --out` must still refuse to overwrite either input bundle.
- No real project artifacts are committed; tests use synthetic fixtures only.
- Error messages may include user-supplied local paths because CLI output is local to the invoker, but the implementation must not add secrets or file contents to structured error details.

## Evidence required

Negative and boundary cases must include:

- A valid `validate` command emits the success envelope and exit 0.
- An invalid bundle emits the error envelope with `invalid_bundle` or a more specific input code and exit nonzero; it never emits Rust's error-chain text as the machine result.
- A digest-mismatched review emits `bundle_digest_mismatch` and exit nonzero.
- A missing review anchor emits `anchor_not_found` and exit nonzero.
- A missing input file emits `input_unreadable` and exit nonzero.
- Query commands preserve their existing result JSON inside `result`, and CLI/HTTP parity holds after unwrapping the envelope.
- `scan` warnings appear as structured top-level `warnings` in envelope mode.
- Legacy mode preserves the pre-envelope success shapes closely enough for migration (`Valid bundle`, raw JSON query results, and human-readable startup line).
- No command prints a second stdout document in envelope mode; scan warnings do not leak as human stderr in that mode.

## Verification

- `cargo test --locked`
- `cargo clippy --locked --all-targets -- -D warnings`
- `cargo build --locked`
- `npm --prefix web test`
- `npm --prefix web run build`
- `node tests/cli-http-parity.mjs`
- `node tests/candidate-mapping-acceptance.mjs`
