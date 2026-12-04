use super::{
    cli_error, cli_success, invalid_input, path_query, read_bundle_cli, sha256_hex, usage_error,
    write_failed, write_new_file, Bundle, CliError, CliSuccess, Node, Relation,
};
use std::{collections::HashMap, ffi::OsString, fmt::Write as _, io, path::Path};

const HEADER: &str = r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TraceBlueprint · Offline walkthrough</title>
<style>
:root{color-scheme:light dark}body{margin:3rem auto;max-width:48rem;padding:0 1.2rem;font:1rem/1.55 system-ui}
section{border:1px solid #7d8490;border-radius:12px;padding:.8rem 1.2rem;margin:1rem 0}
:target{outline:3px solid #6085c6;scroll-margin-top:1rem}code{overflow-wrap:anywhere}
nav a{display:inline-block;margin:.25rem .7rem .25rem 0}
</style></head><body>
<h1>TraceBlueprint · Offline walkthrough</h1>
<p>Declared relationships in one snapshot. Not an execution trace or a retest.</p>
"#;

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn write_locators(html: &mut String, node: &Node) {
    let source = node.display_source();
    let links = node.code_links.as_deref().unwrap_or_default();
    if source.is_none() && links.is_empty() {
        html.push_str("<p>No source locator supplied.</p>");
        return;
    }
    html.push_str("<p>Declared locators, not checked on disk.</p>");
    if let Some(source) = source {
        write!(html, "<p><code>{}</code></p>", escape(source)).unwrap();
    }
    if !links.is_empty() {
        html.push_str("<ul>");
        for link in links {
            write!(html, "<li><code>{} :: {}</code>", escape(&link.path), escape(&link.symbol)).unwrap();
            if let Some(revision) = &link.revision {
                write!(html, " · revision <code>{}</code>", escape(revision)).unwrap();
            }
            html.push_str("</li>");
        }
        html.push_str("</ul>");
    }
}

pub(super) fn run(args: &[OsString]) -> Result<CliSuccess, CliError> {
    let arg = |n: usize| args[n].to_str().ok_or_else(usage_error);
    let (snapshot, from, to) = (arg(2)?, arg(3)?, arg(4)?);
    let output = Path::new(&args[5]);
    if !output.is_absolute()
        || output.to_str().is_none()
        || output.extension().and_then(|s| s.to_str()) != Some("html")
    {
        return Err(invalid_input("output must be a UTF-8 absolute .html path"));
    }
    let bytes = read_bundle_cli(Path::new(&args[1]))?;
    let bundle: Bundle = serde_json::from_slice(&bytes)?;
    let version = bundle.versions.iter().find(|v| v.id == snapshot)
        .ok_or_else(|| cli_error("snapshot_not_found", "snapshot not found"))?;
    let nodes: HashMap<_, _> = version.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let start = nodes.get(from).ok_or_else(|| cli_error("object_not_found", "start object not found"))?;
    if !nodes.contains_key(to) {
        return Err(cli_error("object_not_found", "end object not found"));
    }
    let hops = path_query::declared_dependency_path(&version.edges, from, to)
        .ok_or_else(|| cli_error("no_path", "no declared dependency/call path within 8 hops"))?;
    let digest = sha256_hex(&bytes);
    let mut html = String::from(HEADER);
    write!(html, "<p>Snapshot: <strong>{}</strong> · <code>{}</code><br>Bundle SHA-256: <code>{digest}</code></p><nav aria-label=\"Walkthrough steps\">", escape(&version.label), escape(snapshot)).unwrap();
    let steps: Vec<_> = std::iter::once(*start).chain(hops.iter().map(|e| nodes[e.to.as_str()])).collect();
    for (i, node) in steps.iter().enumerate() {
        write!(html, "<a href=\"#step-{i}\">{}. {}</a>", i + 1, escape(&node.label)).unwrap();
    }
    html.push_str("</nav>");
    for (i, node) in steps.iter().enumerate() {
        write!(html, "<section id=\"step-{i}\"><h2>{}. {}</h2><code>{}</code>", i + 1, escape(&node.label), escape(&node.id)).unwrap();
        if let Some(edge) = hops.get(i) {
            let relation = if edge.relation == Relation::Calls { "calls" } else { "dependsOn" };
            write!(html, "<p><strong>{relation}</strong> → <a href=\"#step-{}\">{}</a></p>", i + 1, escape(&steps[i+1].label)).unwrap();
        }
        write!(html, "<p><a href=\"#source-{i}\">Source locator</a></p><div id=\"source-{i}\">").unwrap();
        write_locators(&mut html, node);
        html.push_str("</div></section>");
    }
    html.push_str("</body></html>\n");
    write_new_file(output, html.as_bytes()).map_err(|err| {
        if err.kind() == io::ErrorKind::AlreadyExists {
            cli_error("conflict", "output already exists")
        } else {
            write_failed(err)
        }
    })?;
    Ok(cli_success("export-walkthrough", serde_json::json!({
        "status": "exported", "outputPath": output, "snapshotId": snapshot,
        "bundleSha256": digest, "hops": hops.len(), "runtimeEvidence": "notAssessed"
    }), None))
}
