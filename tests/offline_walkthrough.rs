use serde_json::Value;
use std::{fs, path::{Path, PathBuf}, process::Command, time::{SystemTime, UNIX_EPOCH}};

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn export(bundle: &Path, from: &str, to: &str, html: &Path) -> (bool, Value) {
    let result = Command::new(env!("CARGO_BIN_EXE_preview-provenance"))
        .arg("export-walkthrough")
        .arg(bundle)
        .args(["v2", from, to])
        .arg(html)
        .output()
        .unwrap();
    let stream = if result.stdout.is_empty() { &result.stderr } else { &result.stdout };
    (result.status.success(), serde_json::from_slice(stream).unwrap())
}

#[test]
fn offline_export_preserves_bundle_and_renders_only_declared_path() {
    let id = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let dir = Scratch(std::env::temp_dir().join(format!("tb-export-{}-{id}", std::process::id())));
    fs::create_dir(&dir.0).unwrap();
    let bundle = dir.0.join("bundle.json");
    let original = include_bytes!("../examples/demo.bundle.json");
    fs::write(&bundle, original).unwrap();
    let html = dir.0.join("walkthrough.html");
    let (ok, result) = export(&bundle, "target:cta", "service:placement", &html);
    assert!(ok, "{result}");
    assert_eq!(result["result"]["outputPath"], html.to_str().unwrap());
    assert_eq!(result["result"]["hops"], 2);
    assert_eq!(result["result"]["runtimeEvidence"], "notAssessed");
    let body = fs::read_to_string(&html).unwrap();
    for expected in ["Auto-assemble", "dependsOn", "Assembly Panel", "calls", "Placement Service",
        "href=\"#source-2\"", "Not an execution trace or a retest.", "default-src 'none'"] {
        assert!(body.contains(expected), "missing {expected}");
    }
    assert!(!body.contains("<script"));
    assert_eq!(body.matches("href=\"#").count(), 8);
    let (_, repeat) = export(&bundle, "target:cta", "service:placement", &html);
    assert_eq!(repeat["error"]["code"], "conflict");
    assert_eq!(fs::read_to_string(&html).unwrap(), body);
    assert_eq!(fs::read(&bundle).unwrap(), original);

    let end = dir.0.join("absent.html");
    let (ok, reverse) = export(&bundle, "service:placement", "target:cta", &end);
    assert!(!ok);
    assert_eq!(reverse["error"]["code"], "no_path");
    assert!(!end.exists());

    let mut edited: Value = serde_json::from_slice(original).unwrap();
    let snapshot = edited["versions"].as_array_mut().unwrap().iter_mut().find(|v| v["id"] == "v2").unwrap();
    let node = snapshot["nodes"].as_array_mut().unwrap().iter_mut().find(|n| n["id"] == "service:placement").unwrap();
    node.as_object_mut().unwrap().remove("source");
    node["codeLinks"] = serde_json::json!([{"path":"missing<&>.rs","symbol":"render","revision":"test-rev"}]);
    let variant = dir.0.join("variant.json");
    fs::write(&variant, serde_json::to_vec(&edited).unwrap()).unwrap();
    let second = dir.0.join("structured.html");
    let (ok, structured) = export(&variant, "target:cta", "service:placement", &second);
    assert!(ok, "{structured}");
    let text = fs::read_to_string(second).unwrap();
    assert!(text.contains("missing&lt;&amp;&gt;.rs :: render") && text.contains("test-rev"));

    let snapshot = edited["versions"].as_array_mut().unwrap().iter_mut().find(|v| v["id"] == "v2").unwrap();
    let edge = snapshot["edges"].as_array_mut().unwrap().iter_mut().find(|e| e["from"] == "target:cta" && e["to"] == "component:assembly-panel").unwrap();
    edge["inferred"] = true.into();
    fs::write(&variant, serde_json::to_vec(&edited).unwrap()).unwrap();
    let (ok, inferred) = export(&variant, "target:cta", "service:placement", &end);
    assert!(!ok);
    assert_eq!(inferred["error"]["code"], "no_path");
    assert!(!end.exists());
}
