# TraceBlueprint cloud review

Pick a repository and a commit before starting. Use the bundled synthetic assembly demo for cloud review; do not forward a local service containing private captures, transcripts, or findings.

## Browser-only lane

In a Codex Cloud checkout, or another isolated Linux runner, use Node.js 22.12 or later:

```sh
npm --prefix web ci
npm --prefix web test
npm --prefix web run build
npm --prefix web run preview -- --port 4173 --strictPort
```

Open port **4173** using the cloud session’s same-environment browser or private preview if available. This server supplies the demo bundle at `/api/bundle`; uploading `web/dist` as a plain static folder is not equivalent. Do not expose the local Rust workbench or weaken its loopback checks to obtain a preview.

## Verify the handoff

1. Open **Prototype**, then **Auto-assemble**. Confirm the synthetic run reports an outcome, not just a loaded canvas.
2. Select **Auto-assemble** in the **Nodes** panel, then switch between **3D** and **2D**. Open **Details → Finding** and verify the anchor is `v2 / target:cta`. Switch the snapshot to v1 and verify it resolves to **Start Assembly** when present.
3. Return to v2, fill the four finding fields, and download the JSON. Check that the object and snapshot match and the bundle digest equals the SHA-256 of the served demo bundle.
4. Record the exact commit, lane, result, and any checks that were not run. A screenshot describes that session; it is not proof of an unrelated application run.

To repeat the browser checks automatically, install Python Playwright in a disposable environment and run:

```sh
python -m pip install playwright
python -m playwright install chromium
python tests/cloud-browser-smoke.py
```

`TB_CHROMIUM` can point at a runner-provided Chromium executable. The smoke uses a fresh browser context and refuses non-loopback URLs. It downloads and verifies one synthetic finding without saving to workbench storage.

The browser-only lane does not verify Rust routes, durable server-side storage, or the CLI. Use the [local Rust quick start](../README.md#quick-start) for those checks. A fresh Rust build currently needs access to the locked ONNX Runtime dependency's native binary distribution; if the download fails, report the Rust lane as blocked rather than substituting a web result.

### Full Rust lane: native runtime prerequisite

The normal local quick start uses the dependency's native download. In a temporary **Linux x86-64** cloud runner, if that distribution host is unavailable, the following alternative was tested with the lockfile that requests ONNX Runtime **1.31.0**. Match the native runtime to the current lockfile and build output; do not apply this to a different architecture or version. This does not change the repository or test the optional model-download path.

```sh
ort_cache="$(mktemp -d)"
python -m pip install --only-binary=:all: --no-deps --target "$ort_cache" onnxruntime==1.31.0
ort_dir="$ort_cache/onnxruntime/capi"
ln -s libonnxruntime.so.1.31.0 "$ort_dir/libonnxruntime.so"
ln -s libonnxruntime.so.1.31.0 "$ort_dir/libonnxruntime.so.1"
export ORT_LIB_LOCATION="$ort_dir"
export ORT_PREFER_DYNAMIC_LINK=1
export LD_LIBRARY_PATH="$ort_dir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
cargo test --locked
PORT=4174 cargo run --locked
```

After building the web assets, run `TB_URL=http://127.0.0.1:4174 python tests/cloud-browser-smoke.py` from another shell. Keep the service on loopback.
