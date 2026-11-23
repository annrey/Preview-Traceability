# Preview & Provenance web demo

All displayed sources are **synthetic**. The mock is an inspectable UI, not a working assembly algorithm or verified audit system.

```sh
npm install --cache /tmp/preview-npm-cache
npm run dev  # localhost only
npm run build
```

The app requests `/api/bundle`; a missing API (404 / network unavailable) uses the bundled `../examples/demo.bundle.json`. Vite's development-only HTML fallback is also recognized. Successful invalid JSON/schema responses surface an error rather than silently loading demo data.

Schema v1: `versions: [{id,label,nodes:[{id,label,kind,description?,status?,source?,content?}],edges:[{from,to,type}]}]`. Kinds: target, decision, evidence. `supportedBy` / `derivedFrom` point toward provenance; `affects` is evidence → target and is normalized for tracing. Stable target IDs persist between snapshots. Evidence selection reverses graph traversal to show affected targets.

HTML and Mermaid nodes use stable `data-node` identifiers. All graph nodes are also keyboard-accessible buttons. Mermaid and Three.js load dynamically from local build chunks, never a CDN. If either renderer fails, selection and evidence remain usable. A WebGL-less environment displays a clear fallback. The 3D view is the same graph arranged in three role layers, not a spatial reconstruction of source data.

## Classified graph views

Select **2D Logic Map** or **3D context** to inspect the same focused neighborhood. Both show the recorded edge directions and relation labels, preserve selection across views, and share the **All / Logic / Development Evidence** filter. The map looks up to two hops from the selected node and caps the number of items shown. The relationship list and full snapshot node picker work without WebGL.

The detail panel traces logical dependencies and development provenance separately (up to three directed hops). An implementation dependency is not automatically proof; reverse evidence tracing never walks logic edges.

Run `npm test` for the graph traversal and scope tests.
