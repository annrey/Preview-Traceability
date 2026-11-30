# Unconfirmed links, path words, and JSX label text

**Outcome:** On the built-in demo, an unresolved or inferred link stays unconfirmed and is described as not proof, including a stored confirmation note. A path result names the object caption a designer already sees and says supporting evidence was not assessed. A JSX string expression or a template with no substitution becomes `scan.visibletext`. A function-argument string does not.

**Pinned inputs:** Implementation [`1d57ddc`](https://github.com/annrey/Preview-Traceability/commit/1d57ddc0253bcba576884b6444b0bfb8184c3ccc) on `cursor/review-followups-f430`, based on [`1e5286e`](https://github.com/annrey/Preview-Traceability/commit/1e5286ec427a99599d06717991030a7e1e93527f). Demo bundle `examples/demo.bundle.json`, served as `assembly-demo`. The scan proof is the synthetic file written under the temp directory by `jsx_string_expressions_become_visible_text_and_call_arguments_do_not`. No H5GAME source was read into the repository.

**Allowed side effects:** Inspector copy, path-result copy, and visible-text extraction for a JSX child that is itself a string or a substitution-free template. No confirmation write. The path API still returns `supporting_evidence_not_assessed`.

## Checks

| Check | Result |
| --- | --- |
| Validate Edge Contact keeps `derivedFrom · unresolved` and shows the stored note | **Verified, browser.** Overview also says an unresolved, inferred, or stale link is not proof, beside "Supporting records available". The edge in `examples/demo.bundle.json` stays `unresolved` and `inferred`. |
| Assembly Panel does not gain that sentence | **Verified, negative.** Its Links tab shows `calls · confirmed` and no proof sentence. Unit test on the same object. |
| An inferred link with no note invents none | **Verified, function level.** The markup says `derivedFrom · inferred` and has no `link-note`. |
| Path from Assembly Panel to Placement Service | **Verified, browser.** The result says Assembly Panel and Placement Service, keeps both stable ids, and says "Supporting evidence was not assessed." The gap kind on the result object stays `supporting_evidence_not_assessed`. |
| A missing destination is not turned into a call | **Verified, negative.** The no-path markup names the id and does not draw a calls arrow. |
| `{"Save"}` and `` {`Keep draft`} `` become `scan.visibletext` | **Verified.** Tokens `save`, `keep`, and `draft` are on `module:SaveButton.tsx`. |
| `log("Archive")`, `{log("Publish")}`, and `` {`Queued ${name}`} `` stay out | **Verified, negative.** Those tokens are absent from `scan.visibletext`. |
| Web suite and typecheck | **Verified.** 89 web tests passed. `tsc --noEmit` passed. |
| Rust suite and clippy | **Verified.** `cargo test --locked`: 191 passed. `cargo clippy --locked --all-targets -- -D warnings` passed. |

Open pull requests #63, #64, and #65 were still open and were not reimplemented. Prototype-card overlap, the Details count, 3D sprite hover, the second Compare-with control, declaration-only `codeLinks`, package imports, stylesheet non-module gaps, and unused Vite aliases were left unchanged. This is not a v1.0 claim.
