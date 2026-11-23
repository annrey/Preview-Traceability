# Rust, Skill, and Agent

| Part | Responsibility |
| --- | --- |
| Rust CLI | Validate the finding, resolve the exact snapshot and object, and return direct relationships and record IDs. |
| TypeScript viewer | Display the prototype, graph, and local run observations; export findings. |
| [Skill](../skills/preview-traceability/SKILL.md) | Specify when to review, which command to use, and how to report missing evidence. |
| [Agent role](../agents/preview-reviewer.md) | Reproduce or review one reported behavior and propose the next check. |

`review` returns versioned JSON. A nonzero exit means no review report was produced; read the error. A successful report with an empty `linkedRecordIds` list has a valid anchor but no direct supporting record. IDs listed in a successful result are traceable links, not a causal conclusion.

The skill and role are opt-in Markdown, not Rust programs or a resident agent. Codex or OpenCode can be given these files with a selected bundle. No automatic installation or launch is supplied.
