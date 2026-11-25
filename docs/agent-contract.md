# Rust, Skill, and Agent

| Part | Responsibility |
| --- | --- |
| Rust CLI | Validate the finding, resolve the exact snapshot and object, and return direct relationships and record IDs. |
| TypeScript viewer | Display the prototype, graph, and local run observations; export findings. |
| [Skill](../skills/preview-traceability/SKILL.md) | Specify when to review, which command to use, and how to report missing evidence. |
| [Agent role](../agents/preview-reviewer.md) | Reproduce or review one reported behavior and propose the next check. |

| CLI result | Meaning | Reviewer response |
| --- | --- | --- |
| Exit 0, `linkStatus: directLinksFound` | The anchor resolved; `linkedRecordIds` lists direct records. | Cite the IDs. Do not claim causation. |
| Exit 0, `linkStatus: noDirectLinks` | The anchor resolved; `linkedRecordIds` is empty. | Report a direct evidence gap. |
| Nonzero exit | No review report was produced. | Report the error. Do not treat it as an evidence gap. |

On the current v1 path, `bundleVerification: "verified"` means the supplied bundle bytes match the digest in the finding. `legacyUnverified` means the finding supplied no digest. A substituted bundle with a different digest fails review. Report the bundle result alongside the resolved object and its link status. The run and candidate IDs in a v1 finding are author-supplied references.

The planned v2 receipt covers the selected workbench simulation. Its status names and optional later comparison are defined once in the [receipt outcome contract](original-run-receipt-design.md#4-runtime-evidence-outcomes). Reports from the current CLI omit these fields. An agent reading such a report can say that receipt consistency was not assessed.

The skill and role are opt-in Markdown, not Rust programs or a resident agent. Codex or OpenCode can be given these files with a selected bundle. No automatic installation or launch is supplied.
