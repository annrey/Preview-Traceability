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

The CLI checks the anchor in the selected bundle. It does not prove that this is the original bundle or authenticate reported runtime IDs.

The skill and role are opt-in Markdown, not Rust programs or a resident agent. Codex or OpenCode can be given these files with a selected bundle. No automatic installation or launch is supplied.
