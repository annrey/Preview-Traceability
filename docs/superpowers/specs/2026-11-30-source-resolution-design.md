# Revision-aware source resolution design

Date: 2026-11-30
Status: approved implementation slice

## Outcome

`validate` keeps structural validation separate from source availability. It always reports source-resolution coverage in the envelope result:

- without `--source-root`, references are `notChecked` and offline review remains valid;
- with `--source-root`, each structured `codeLinks` entry is checked read-only within that explicitly selected root;
- with `--source-revision`, a link whose recorded `revision` differs is `staleRevision` rather than resolved;
- existing files whose symbol cannot be found are `symbolNotFound`; missing or unreadable files are `missingSource`; unsafe/out-of-root references are `invalidReference`.

A `resolved` result means only that the reference exists syntactically in the selected root at the selected revision. It does not authenticate source, prove execution, or verify behavior.

## CLI

```text
preview-provenance validate <bundle.json> [--source-root <dir>] [--source-revision <rev>]
```

`--source-revision` requires `--source-root`. Legacy text output remains `Valid bundle`; machine-readable detail is additive envelope data.

## Output shape

`result.sourceResolution` contains:

- `status`: `notChecked`, `noReferences`, `resolved`, or `issuesFound`;
- `root` and `revision` when supplied;
- `counts` by `total`, `resolved`, `staleRevision`, `missingSource`, `symbolNotFound`, `invalidReference`, `notChecked`;
- `references`: bounded per-link records `{snapshot,nodeId,path,symbol,revision,status,reason?}`.

## Boundaries

Only files beneath the canonical source root are read. Absolute paths, parent traversal, empty paths, and existing symlinks escaping the root are invalid references. TypeScript/JavaScript parsing is syntax-only and never executes target code. No target files are written.
