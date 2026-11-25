# Preview & Provenance web demo

The included sources are **synthetic**. The prototype on snapshot `v2` runs a deterministic local placement algorithm. Its in-memory observations describe one workbench run. The development records come from the selected bundle.

```sh
npm install --cache /tmp/preview-npm-cache
npm run dev  # localhost only
npm run build
```

The app requests `/api/bundle`. Vite dev and preview serve the bundled synthetic demo directly; the Rust server enables it only when started without a bundle path. Explicit files are read-only. Failed responses and invalid data show an error instead of substituting the demo.

Schema v1: `versions: [{id,label,nodes:[{id,label,kind,description?,status?,source?,content?}],edges:[{from,to,type}]}]`. Node kinds: target, component, decision, service, data, evidence, session, agent, and action. `supportedBy` / `derivedFrom` point toward provenance; `affects` is evidence → target and is normalized for tracing. Stable target IDs persist between snapshots. Evidence selection reverses graph traversal to show affected targets.

Snapshot and node IDs must be nonblank and at most 128 Unicode characters, matching finding anchors. Optional `description` and `content` fields must be strings or null; the Rust server rejects other types before serving a bundle.

HTML and Mermaid nodes use stable `data-node` identifiers. All graph nodes are also keyboard-accessible buttons. Mermaid and Three.js load dynamically from local build chunks, never a CDN. If either renderer fails, selection and evidence remain usable. A WebGL-less environment displays a clear fallback. The 3D view is the same graph arranged in three role layers, not a spatial reconstruction of source data.

## Classified graph views

Select **2D Logic Map** or **3D context** to inspect the same focused neighborhood. Both show the recorded edge directions and relation labels, preserve selection across views, and share the **All / Logic / Development Evidence** filter. The map looks up to two hops from the selected node and caps the number of items shown. The relationship list and full snapshot node picker work without WebGL.

The detail panel traces logical dependencies and development provenance separately (up to three directed hops). An implementation dependency is not automatically proof; reverse evidence tracing never walks logic edges.

Run `npm test` for the graph traversal and scope tests.

## Run the assembly prototype

Open **Preview** on the built-in demo's `v2` snapshot. Select **Auto-assemble** to evaluate the supplied candidates and install the first valid part. **Inspect Logic** opens the separate graph view. The 2D Logic Map and 3D Context display the same live observations and run ID. Return to the HTML preview to see the installed grid, or select **Reset** to restore the original grid. Finding v1 exports only the selected run and candidate IDs as runtime references. Other snapshots and imported bundles are non-executing previews.
