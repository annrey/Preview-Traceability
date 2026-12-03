# TraceBlueprint Space for Codex

**v0.1.1 development preview.** Explore a simulated product in place. Select a gate or the dispatch status to see its logic, source line, and test evidence without leaving the scene.

## Install

Requires a Codex CLI that supports plugin marketplaces, and Node.js 20 or later. No npm packages or API keys are required. The published v0.1.0 remains available from a terminal:

```sh
codex plugin marketplace add annrey/TraceBlueprint --ref codex-space-v0.1.0
codex plugin add traceblueprint-space@traceblueprint
```

In a new Codex session, invoke the **TraceBlueprint Space** skill and ask it to open the demo. If the in-app browser is available, use it to open the printed loopback URL beside the chat; otherwise open it in a regular browser on the same computer. The plugin does not register a native panel or guarantee that the panel opens automatically.

You can also run the demo without a plugin: check out this branch, then run `node plugins/traceblueprint-space/serve.mjs` from the checkout root. Press Ctrl+C in the serving terminal to stop the local preview.

## Try the outage

Start at the healthy street. Select the gate, open its controller and power rule, and follow the dispatch status. Return to **Operate**, simulate an outage, and inspect build A: the gate incorrectly remains open. The evidence points to the exact branch in the included source. Build B closes the gate and changes the route. The other, similarly named gate is an unverified match.

The gate logic and its checks execute locally. The landscape, app data, and Codex action are synthetic. This version does not import Codex history, observe a real session, install hooks, access an external service, or change your project. The preview binds only to a loopback address on an OS-selected port.

To remove the plugin, run `codex plugin remove traceblueprint-space@traceblueprint`. Remove the TraceBlueprint marketplace separately if you no longer want it listed.

## Test the development checkout

Run `node --test plugins/traceblueprint-space/evidence.test.mjs`. Switch **Evidence run** to **Unrecorded** to see why a different run cannot verify the selected run. This switches the evidence filter, not the simulated scene. Ranked candidates are not proof.
