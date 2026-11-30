# Agent Transcript Integration

Status: implemented for four providers. `preview-provenance import` converts a user-selected agent transcript into a deterministic import report of evidence records. No recorder, live connector, or agent launcher is included — the importer only reads files you point it at.

## Usage

```bash
preview-provenance import codex <run.jsonl>              # codex exec --json output
preview-provenance import opencode export <session.json> # session export --sanitize
preview-provenance import opencode run <run.jsonl>       # opencode run --format json
preview-provenance import claudecode <transcript.jsonl>  # ~/.claude/projects/*/*.jsonl transcript
preview-provenance import devin <session.json|jsonl>     # session events export or JSONL
preview-provenance import <...> --map sidecar.json       # optional object mapping
preview-provenance import <...> --bundle bundle.json --snapshot <id>  # optional target membership check
```

The report (`schemaVersion: 1`) contains `provider`, the input `format`, `run.id`/`run.partial`, `records[]` (deterministic `rec:` ids, `kind`, `label`, bounded redacted `excerpt`, retained `native` ids, `source` line number, optional `artifact`, optional `objectId`), `unmapped` record ids, and `stats` (lines, unknown events skipped, malformed lines with numbers). Records become `proposal`, `recordedAction`, or `observedArtifactChange`; tool arguments and command output never enter the excerpt, and secrets/machine paths are redacted. A `--map` sidecar (`{"schemaVersion":1,"map":{"<rec-id|line:N|native-id>":"<object-id>"}}`) is the only way a record links to a design object — everything else stays in `unmapped`. Reimporting the same file produces identical ids, so nothing duplicates.

When a sidecar key matches, the compatibility `objectId` remains the highest-precedence winner and an additive `mapping` object records `basis`, all matching `candidates` in precedence order, non-winning `conflicts`, `target`, and `confirmation: "unconfirmed"`. Precedence is current record id, per-record native ids, unsalted legacy record alias, `line:N`, run-wide session id, then salted legacy alias. Optional `--bundle` and `--snapshot` must be supplied together; the bundle is schema-validated, a missing snapshot fails import, and each mapped object is reported as `target.status` `present` or `missing` in that snapshot, with `target.bundleSha256` identifying the exact bundle bytes checked. Without those flags the target is `unverified`. Even a present target is still only an unconfirmed reviewer-side mapping, not evidence of structure or execution. Curated fixtures live in `examples/adapters/` and are covered by cargo tests.

## Design notes (kept from the original proposal)

Both adapters produce the same small set of evidence records from files a user explicitly selects. The vendor format stays at the import boundary; the preview does not need to know which agent generated a record.

| Source | First input | Later, only if needed |
| --- | --- | --- |
| [Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode) | A captured `codex exec --json` JSONL stream. Track the documented `thread.started` and relevant `item.*` events, retaining available IDs. Do not assume every event includes a turn ID or the original user prompt. | [Codex App Server](https://learn.chatgpt.com/docs/app-server) for explicit thread/turn/item subscriptions in a future interactive client. |
| [OpenCode CLI](https://opencode.ai/docs/cli/commands/) | A selected `opencode session export <sessionID> --sanitize` JSON file for an existing session, or JSONL captured from `opencode run --format json` for a new run. Treat them as separate input formats and still preview sanitized exports before use. | A documented SDK or event subscription when live updates prove useful. |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | A transcript JSONL (`~/.claude/projects/<project>/*.jsonl`): `user`/`assistant` entries whose `message.content` blocks carry `text` and `tool_use`. `Edit`/`Write`/`MultiEdit`/`NotebookEdit` calls become artifact links via `input.file_path`; `isApiErrorMessage` marks the run partial. `system`/`summary`/`file-history-snapshot`/`queue-operation`/`progress` envelopes are recognized and skipped. | — |
| Devin | A session export — either one JSON document with `events`/`messages`, or JSONL of the same event objects. `message`/`user_message` become proposals (user → human instruction), `tool_call`/`exec` actions keep only the tool or program name, `file_edit`/`write`/`patch` become artifact links, `error`/`failure` marks the run partial; `status`/`lifecycle`/`todo`/`knowledge`/`secret`/`shell_output` envelopes are skipped. | — |

Use curated fixtures with versioned input samples. Unrecognized event types should be counted and skipped; malformed lines should be reported with line numbers. Mark partial or failed runs explicitly. The importer should never start or resume an agent itself.

## Evidence model

Retain the source provider, export/run identifier, available native session/turn/message/action IDs, and a bounded excerpt. Keep an explicit local source location such as the event line number and an artifact reference such as commit SHA and relative path. Do not invent missing IDs or assume a deep link exists. Use an authorized source link only if one is actually supplied and readable.

A record can say **proposal**, **human approval**, **recorded action**, **observed artifact change**, or **verification**. Preserve the evidence links separately from logical dependencies. Use a stable design ID such as `target:cta` to link the same object across revisions. Link an action to a design object only through an explicit sidecar mapping or a reviewer-confirmed association. Paths and timestamps alone are suggestions, not proof.

Example: both adapters might supply an action record for editing a label, but the before/after diff is what shows that the artifact changed. Neither proves a reviewer approved it. All three records can be linked separately.

## Privacy and acceptance

- Read only files the user selects. Do not scan vendor state directories, hidden reasoning, or unrelated projects.
- Keep raw logs local and uncommitted. Before saving selected evidence, preview and redact excerpts; omit tool arguments and command output by default. Strip secrets and machine-specific paths from any shareable export.
- Import one synthetic fixture per provider and verify both can attach evidence to the same object without conflating their native identifiers.
- Import the same file twice without duplicate records. Test an unknown event type, a missing ID, a failed action, and a secret-shaped value that must not appear in the output.
- A mapped object must show its actual record and support reverse lookup. An unmapped record must remain visible as unlinked, never become a fabricated approval or a verified change.
