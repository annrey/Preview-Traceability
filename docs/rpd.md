# TraceBlueprint product requirements

**Target:** A second reviewer can open a reported software behavior and reach the original evidence without an explanation from the first reviewer.

## Review contract

| Requirement | Planned behavior |
| --- | --- |
| Select the behavior | Start from a user-selected capture, recording, scene export, prototype, or synthetic simulation. Support locators such as a hotspot, object key, time range, event, or state transition. A label or coordinate alone is not cross-version identity. |
| Keep one selection | Preview, 2D, 3D, and evidence panels refer to the same object and snapshot. Saved viewpoints recover that identity or say it is missing. |
| Trace with context | Distinguish composition, declared dependencies, and evidence. Show each hop and its status. Traversal cannot promote inferred, stale, or ambiguous links. |
| Compare a fix | Show original and current artifact, source, and test receipt side by side. A later reproduction can support the fix; it cannot replace the original observation. |
| Hand it off | Preserve the exact original submission and artifact identity. A portable handoff opens independently of the live workspace and makes missing or mismatched inputs explicit. |
| Make uncertainty visible | Keep not checked, not found, unresolved, mismatched, and verified distinct. A resolved source locator shows presence, not execution or causation. |

## Non-invasive by default

Read only inputs the reviewer selects. Keep annotations, mappings, and findings outside the target project. Do not execute imported content, inject instrumentation, collect session history, or upload local artifacts automatically. A simulation is a separate environment; its observations are not target execution evidence. Use reviewer-confirmed identities and keep a locator separate from cross-revision identity. When a source link is ambiguous or stale, preserve the previous anchor and ask for reconfirmation rather than rebinding it. Static extraction or an explicit Codex-assisted suggestion may offer a candidate, but cannot confirm its own links. No model runtime or downloader is bundled.

## Optional hook contract

Consider temporary instrumentation only if a specific question cannot be answered with selected artifacts or simulation. Require explicit approval for the exact target, purpose, data allowed, and expiry. Use recognizable markers and a removal manifest. Verify cleanup against the baseline and report anything left behind. Hooks are not required for v1.0.

[Roadmap](roadmap.md) · [Vision](vision.md)
