# pluginData metadata-cap policy design

Date: 2026-11-29
Status: approved direction, ready for implementation planning

## Goal

Make scan metadata merging deterministic when an existing artifact node is near the validated 50-entry `pluginData` cap. The output must never show stale `scan.*` facts as if they were fresh, must not evict user/adapter metadata, and must not change the inferred-only candidate trust boundary.

## Approved decision

Use **adapter metadata priority with all-or-none scan facts**.

When `map-candidates` refreshes a scan module that already exists in an artifact draft:

1. Preserve every existing non-`scan.*` plugin entry unchanged.
2. Treat existing `scan.*` entries as replaceable cache, never as user metadata.
3. Copy the fresh scan node's complete `scan.*` metadata only if all preserved adapter entries plus all fresh scan entries fit within the 50-entry cap.
4. If the complete set does not fit, omit all scan entries for that node. Do not copy a partial scan metadata set and do not evict adapter entries.
5. If no entries remain, remove `pluginData`; otherwise write the deterministic merged map and validate the resulting draft.

Absence of scan entries on a capacity-constrained merged node means the scan display cache was omitted. It does not mean ranking lacked scan facts: ranking input is the original scan bundle, and candidate edge provenance remains the authoritative record of the ranking run.

## Rejected alternatives

- **Scan facts win:** would evict user/adapter metadata and violates the non-invasive owner-metadata priority documented in the milestone findings.
- **Raise or version the 50-entry cap:** adds schema migration and compatibility cost without clarifying the authority boundary.
- **Partial scan facts:** can look complete while silently omitting some evidence fields, recreating the same misleading provenance problem in a smaller form.
- **No scan metadata on existing nodes:** simpler but unnecessarily removes useful metadata in the common case where everything fits.

## Scope

- Change only scan-metadata merge behavior in candidate mapping and its tests/docs.
- No automatic confirmation, bulk confirmation, target execution, instrumentation, or modification.
- No schema version change.
- No migration of existing saved artifacts. Refreshing a draft removes stale `scan.*` cache entries when fresh metadata does not fit; existing files on disk are otherwise untouched.

## Evidence required

Negative and boundary cases must include:

- 49 adapter entries plus one stale scan entry, with fresh scan metadata: output preserves all 49 adapter entries and contains no `scan.*` keys; validation passes.
- Exact-fit boundary where adapter entries plus complete fresh scan entries total 50: output preserves adapter entries and includes the complete fresh scan set; validation passes.
- Ordinary refresh below the cap still copies fresh scan metadata.
- A fresh scan with no metadata still clears stale scan cache entries while preserving adapter metadata.
- Candidate edges remain `inferred`; no candidate is auto-confirmed.

## Verification

- `cargo test --locked`
- `cargo clippy --locked --all-targets -- -D warnings`
- `cargo build --locked`
- `npm --prefix web test`
- `npm --prefix web run build`
- `node tests/cli-http-parity.mjs`
- `node tests/candidate-mapping-acceptance.mjs`
