# Preview-Traceability v0.1: Product Specification

Designers and developers use this workbench to review AI-assisted prototypes. Start from a button or a flow node to inspect its rules and evidence, or start from evidence to inspect its impact. The workbench does not generate designs or collect sessions in the background.

## Review walkthrough

1. In v2, use **Auto-assemble** to place a part, then open **Inspect Logic** and select the button in the graph. The evidence panel should show both the original request and the revision record. Runtime observations are shown separately.
2. Select **Revision Record**. The reverse trace should show the button and the affected flow node, not unrelated UI.
3. Reselect the button and switch to v1. The stable object ID should preserve the selection, and the earlier label should read **Start Assembly**.
4. In v2, select **Assembly Workbench**. The viewer should report missing evidence instead of assigning nearby evidence to the title.
5. Switch to **3D Space** only when depth helps. The workbench opens on **2D Logic**. The same selected object stays selected across 2D, 3D Context, and 3D Space. A click selects it. Focus frames or flies to it, and Expand recenters the neighborhood. The prototype stays visible in 3D Space. Comparing v2 to v1 marks added, changed, and removed objects and offers a guided walkthrough.

## Boundaries

- The built-in demo has a runnable, local synthetic feature. The evidence and imported bundles are read-only. A hand-linked record demonstrates a relationship in the sample; it does not independently authenticate an outside source.
- A proposal, an approval, a recorded action, an observed artifact change, and a verified result are different things. Never promote one to another merely because they are adjacent in a session.
- Do not ingest hidden reasoning. Future integrations use only user-selected visible messages, action records, and artifact differences.
- The demo HTML is application-owned. Do not execute arbitrary imported HTML. Use screenshot hotspots for external artifacts until a separately reviewed isolation design is available.
- Public demos must ship synthetic or explicitly approved data only. A private project bundle belongs outside static build assets.
- Keep JSON as the interchange format. Consider SQLite only if multiple projects or concurrent writes warrant it.
