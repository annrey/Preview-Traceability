# Project sync and agent packets

Use these commands with inputs and outputs you are authorized to read or write:

```sh
cargo run --locked -- sync <source-dir> <bundle.json> [snapshot-id]
cargo run --locked -- pack <bundle.json> <output-dir>
```

`sync` creates a bundle on the first run and appends a snapshot on later runs. It reports added and removed objects and edges and carries confirmation forward only when the same endpoints and edge type remain. Earlier snapshots stay intact; new scan edges remain unconfirmed.

`pack` writes `bundle.json` and `agent-packet.json` to the specified output directory. The packet does not run the project or turn inferred edges into confirmed evidence. Inspect it before sharing; it is not automatically sent to an agent.
