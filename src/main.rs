use std::{
    collections::{BTreeSet, HashMap, HashSet},
    env, fs, io,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use axum::{
    body::Bytes, extract::State, http::header::CONTENT_TYPE, response::IntoResponse, routing::get,
    Router,
};
use serde::Deserialize;
use serde_json::Value;
use tower_http::services::ServeDir;

const USAGE: &str = "Usage:
  preview-provenance validate <bundle.json>
  preview-provenance inspect <bundle.json> <version-id> <object-id>
  preview-provenance review <bundle.json> <finding.json>
  preview-provenance serve [bundle.json]
  preview-provenance [bundle.json]
  preview-provenance --help

Without a path, serve examples/demo.bundle.json.
Inspect shows the selected object and its direct edges as JSON.
Review validates a local finding against a bundle and reports explicit links.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bundle {
    schema_version: u64,
    versions: Vec<Version>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Finding {
    schema_version: u64,
    anchor: FindingAnchor,
    title: String,
    reproduction: String,
    expected: String,
    actual: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FindingAnchor {
    snapshot_id: String,
    object_id: String,
    run_id: Option<String>,
    candidate_id: Option<String>,
}

#[derive(Deserialize)]
struct Version {
    id: String,
    label: String,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
}

#[derive(Deserialize)]
struct Node {
    id: String,
    label: String,
    kind: NodeKind,
    #[serde(rename = "status")]
    _status: Option<NodeStatus>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum NodeKind {
    Target,
    Decision,
    Evidence,
    Component,
    Service,
    Data,
    Session,
    Agent,
    Action,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum NodeStatus {
    Supported,
    Missing,
}

#[derive(Deserialize)]
struct Edge {
    from: String,
    to: String,
    #[serde(rename = "type")]
    relation: Relation,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Relation {
    SupportedBy,
    DerivedFrom,
    Affects,
    DependsOn,
    ReadsFrom,
    Calls,
    DocumentedBy,
    RecordedIn,
    PerformedBy,
}

impl Relation {
    fn accepts(&self, from: &NodeKind, to: &NodeKind) -> bool {
        use NodeKind::*;
        match self {
            Self::DocumentedBy => matches!(
                (from, to),
                (
                    Target | Decision | Component | Service | Data,
                    Action | Evidence
                )
            ),
            Self::RecordedIn => matches!((from, to), (Action, Session)),
            Self::PerformedBy => matches!((from, to), (Action, Agent)),
            _ => true,
        }
    }
}

fn validate(bytes: &[u8]) -> Result<(), String> {
    let bundle: Bundle = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    if bundle.schema_version != 1 {
        return Err(format!(
            "unsupported schemaVersion {}; expected 1",
            bundle.schema_version
        ));
    }
    if bundle.versions.is_empty() {
        return Err("bundle must contain at least one version".into());
    }

    let mut version_ids = HashSet::new();
    for version in &bundle.versions {
        if version.id.trim().is_empty() || version.label.trim().is_empty() {
            return Err("version id and label must be nonempty".into());
        }
        if !version_ids.insert(version.id.as_str()) {
            return Err(format!("duplicate version id: {}", version.id));
        }
        let mut nodes = HashMap::new();
        for node in &version.nodes {
            if node.id.trim().is_empty() || node.label.trim().is_empty() {
                return Err(format!(
                    "version {} has a blank node id or label",
                    version.id
                ));
            }
            if nodes.insert(node.id.as_str(), &node.kind).is_some() {
                return Err(format!(
                    "version {} has duplicate node id: {}",
                    version.id, node.id
                ));
            }
        }
        for (index, edge) in version.edges.iter().enumerate() {
            let kind = |id: &str| {
                nodes.get(id).copied().ok_or_else(|| {
                    format!(
                        "version {} edge {index} references unknown node: {id}",
                        version.id
                    )
                })
            };
            if !edge.relation.accepts(kind(&edge.from)?, kind(&edge.to)?) {
                return Err(format!(
                    "version {} edge {index} has invalid endpoint kinds for {:?}: {} -> {}",
                    version.id, edge.relation, edge.from, edge.to
                ));
            }
        }
    }
    Ok(())
}

async fn get_bundle(State(bytes): State<Bytes>) -> impl IntoResponse {
    ([(CONTENT_TYPE, "application/json; charset=utf-8")], bytes)
}

fn read_bundle(path: &Path) -> io::Result<Vec<u8>> {
    let bytes = fs::read(path)
        .map_err(|e| io::Error::new(e.kind(), format!("could not read {}: {e}", path.display())))?;
    validate(&bytes).map_err(|e| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid bundle {}: {e}", path.display()),
        )
    })?;
    Ok(bytes)
}

fn item_by_id<'a>(items: &'a Value, id: &str) -> Option<&'a Value> {
    items
        .as_array()?
        .iter()
        .find(|item| item["id"].as_str() == Some(id))
}

fn inspect(bundle: &Value, version_id: &str, object_id: &str) -> Result<Value, String> {
    let version = item_by_id(&bundle["versions"], version_id)
        .ok_or_else(|| format!("unknown version id: {version_id}"))?;
    let object = item_by_id(&version["nodes"], object_id)
        .ok_or_else(|| format!("unknown object id in version {version_id}: {object_id}"))?;
    let edges = version["edges"].as_array().into_iter().flatten();
    let incident = |field: &str| {
        edges
            .clone()
            .filter(|edge| edge[field].as_str() == Some(object_id))
            .collect::<Vec<_>>()
    };
    Ok(serde_json::json!({
        "versionId": version_id,
        "object": object,
        "incomingEdges": incident("to"),
        "outgoingEdges": incident("from"),
    }))
}

fn review(bundle: &Value, finding_bytes: &[u8]) -> Result<Value, String> {
    let finding: Finding = serde_json::from_slice(finding_bytes).map_err(|e| {
        format!(
            "finding does not match the schema (line {}, column {})",
            e.line(),
            e.column()
        )
    })?;
    if finding.schema_version != 1 {
        return Err("unsupported finding schemaVersion; expected 1".into());
    }
    let anchor = &finding.anchor;
    if anchor.candidate_id.is_some() && anchor.run_id.is_none() {
        return Err("anchor.candidateId requires anchor.runId".into());
    }
    for (field, text, max) in [
        ("title", Some(finding.title.as_str()), 200),
        ("reproduction", Some(finding.reproduction.as_str()), 4000),
        ("expected", Some(finding.expected.as_str()), 4000),
        ("actual", Some(finding.actual.as_str()), 4000),
        ("anchor.snapshotId", Some(anchor.snapshot_id.as_str()), 128),
        ("anchor.objectId", Some(anchor.object_id.as_str()), 128),
        ("anchor.runId", anchor.run_id.as_deref(), 128),
        ("anchor.candidateId", anchor.candidate_id.as_deref(), 128),
    ] {
        if text.is_some_and(|value| {
            value.trim().is_empty() || value.chars().take(max + 1).count() > max
        }) {
            return Err(format!(
                "{field} must contain 1 to {max} characters and not be blank"
            ));
        }
    }

    let mut report = inspect(bundle, &anchor.snapshot_id, &anchor.object_id)?;
    let versions = &bundle["versions"];
    let version = item_by_id(versions, &anchor.snapshot_id)
        .ok_or_else(|| format!("unknown snapshot id: {}", anchor.snapshot_id))?;
    let record_ids: BTreeSet<&str> = report["outgoingEdges"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|edge| matches!(edge["type"].as_str(), Some("documentedBy" | "supportedBy")))
        .filter_map(|edge| edge["to"].as_str())
        .chain(
            report["incomingEdges"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|edge| edge["type"].as_str() == Some("affects"))
                .filter_map(|edge| edge["from"].as_str()),
        )
        .filter(|id| {
            item_by_id(&version["nodes"], id)
                .is_some_and(|node| matches!(node["kind"].as_str(), Some("action" | "evidence")))
        })
        .collect();
    let record_ids = serde_json::json!(record_ids);
    let fields = |value: &Value, names: &[&str]| {
        Value::Object(
            names
                .iter()
                .filter_map(|name| value.get(name).map(|field| ((*name).into(), field.clone())))
                .collect(),
        )
    };
    report["object"] = fields(&report["object"], &["id", "label", "kind", "status"]);
    for name in ["incomingEdges", "outgoingEdges"] {
        report[name] = Value::Array(
            report[name]
                .as_array()
                .into_iter()
                .flatten()
                .map(|edge| fields(edge, &["from", "to", "type"]))
                .collect(),
        );
    }
    report["schemaVersion"] = 1.into();
    report["finding"] = serde_json::from_slice(finding_bytes).map_err(|e| e.to_string())?;
    report["linkedRecordIds"] = record_ids;
    report["scope"] = "Explicit direct bundle links only; runtime, source authenticity and causality are not verified.".into();
    Ok(report)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let args: Vec<_> = env::args_os().skip(1).collect();
    let command = args.first().and_then(|arg| arg.to_str());
    let path = match (command, args.as_slice()) {
        (Some("-h" | "--help"), [_]) => {
            println!("{USAGE}");
            return Ok(());
        }
        (Some("validate"), [_, path]) => {
            read_bundle(Path::new(path))?;
            println!("Valid bundle");
            return Ok(());
        }
        (Some("inspect"), [_, path, version, object]) => {
            let version = version.to_str().ok_or("version id must be valid UTF-8")?;
            let object = object.to_str().ok_or("object id must be valid UTF-8")?;
            let bytes = read_bundle(Path::new(path))?;
            let bundle: Value = serde_json::from_slice(&bytes)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&inspect(&bundle, version, object)?)?
            );
            return Ok(());
        }
        (Some("review"), [_, bundle_path, finding_path]) => {
            let bundle: Value = serde_json::from_slice(&read_bundle(Path::new(bundle_path))?)?;
            let finding_path = Path::new(finding_path);
            let bytes = fs::read(finding_path).map_err(|e| {
                io::Error::new(
                    e.kind(),
                    format!("could not read {}: {e}", finding_path.display()),
                )
            })?;
            let report = review(&bundle, &bytes).map_err(|e| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("invalid finding {}: {e}", finding_path.display()),
                )
            })?;
            println!("{}", serde_json::to_string_pretty(&report)?);
            return Ok(());
        }
        (Some("serve"), [_]) | (_, []) => root.join("examples/demo.bundle.json"),
        (Some("serve"), [_, path]) => PathBuf::from(path),
        (Some("validate" | "inspect" | "review"), _) => return Err(USAGE.into()),
        (Some(command), _) if command.starts_with('-') => return Err(USAGE.into()),
        (_, [path]) => PathBuf::from(path),
        _ => return Err(USAGE.into()),
    };
    serve(root, read_bundle(&path)?).await
}

async fn serve(root: &Path, bytes: Vec<u8>) -> Result<(), Box<dyn std::error::Error>> {
    let app = Router::new()
        .route("/api/bundle", get(get_bundle))
        .fallback_service(ServeDir::new(root.join("web/dist")))
        .with_state(Bytes::from(bytes));
    let port = env::var("PORT").unwrap_or_else(|_| "3000".into()).parse()?;
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))).await?;
    println!("Preview available at http://{}", listener.local_addr()?);
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{inspect, review, validate};

    #[test]
    fn review_validates_anchor_and_reports_only_explicit_direct_record_ids() {
        let bundle = serde_json::json!({"schemaVersion":1, "versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component","source":"Unneeded metadata"},
                {"id":"d","label":"Data","kind":"data"},
                {"id":"a","label":"Action","kind":"action"},
                {"id":"e","label":"Evidence","kind":"evidence"},
                {"id":"x","label":"Indirect","kind":"evidence"},
                {"id":"s","label":"Session","kind":"session"}
            ],"edges":[
                {"from":"c","to":"a","type":"documentedBy","note":"Unneeded metadata"},
                {"from":"e","to":"c","type":"affects"},
                {"from":"c","to":"e","type":"supportedBy"},
                {"from":"c","to":"d","type":"supportedBy"},
                {"from":"d","to":"x","type":"documentedBy"},
                {"from":"a","to":"s","type":"recordedIn"}
            ]
        }]});
        validate(&serde_json::to_vec(&bundle).unwrap()).unwrap();
        let finding = serde_json::json!({
            "schemaVersion":1,
            "anchor":{"snapshotId":"v1","objectId":"c","runId":"run:1","candidateId":"candidate:1"},
            "title":"A finding","reproduction":"Click once","expected":"Accept","actual":"Reject"
        });
        let review_finding =
            |value: &serde_json::Value| review(&bundle, &serde_json::to_vec(value).unwrap());
        let result = review_finding(&finding).unwrap();
        assert_eq!(result["finding"], finding);
        assert_eq!(result["linkedRecordIds"], serde_json::json!(["a", "e"]));
        assert_eq!(result["outgoingEdges"].as_array().unwrap().len(), 3);
        assert_eq!(
            result["object"],
            serde_json::json!({"id":"c","label":"Component","kind":"component"})
        );
        assert!(result["outgoingEdges"][0].get("note").is_none());

        for (field, value) in [
            ("/title", "A".repeat(201)),
            ("/reproduction", "A".repeat(4001)),
            ("/actual", " \n".into()),
            ("/anchor/runId", "A".repeat(129)),
            ("/anchor/objectId", " c".into()),
            ("/anchor/snapshotId", "v2".into()),
        ] {
            let mut bad = finding.clone();
            *bad.pointer_mut(field).unwrap() = value.into();
            assert!(review_finding(&bad).is_err(), "{field}");
        }
        let mut bad = finding.clone();
        bad["anchor"].as_object_mut().unwrap().remove("runId");
        assert!(review_finding(&bad).unwrap_err().contains("requires"));
        for field in ["", "/anchor"] {
            let mut bad = finding.clone();
            bad.pointer_mut(field).unwrap()["private-metadata"] = "not echoed".into();
            assert!(!review_finding(&bad)
                .unwrap_err()
                .contains("private-metadata"));
        }
    }

    #[test]
    fn inspect_preserves_metadata_and_only_returns_direct_edges_in_the_selected_version() {
        let bundle = serde_json::json!({
            "schemaVersion":1,
            "versions":[
                {"id":"v1","label":"Old","nodes":[{"id":"c","label":"Old C","kind":"component"}],"edges":[]},
                {"id":"v2","label":"New","nodes":[
                    {"id":"c","label":"New C","kind":"component","description":"Keep this"},
                    {"id":"s","label":"Service","kind":"service"},
                    {"id":"d","label":"Data","kind":"data"}
                ], "edges":[
                    {"from":"c","to":"s","type":"calls"},
                    {"from":"d","to":"c","type":"dependsOn"},
                    {"from":"s","to":"d","type":"readsFrom"}
                ]}
            ]
        });
        validate(&serde_json::to_vec(&bundle).unwrap()).unwrap();
        let result = inspect(&bundle, "v2", "c").unwrap();
        assert_eq!(result["object"]["label"], "New C");
        assert_eq!(result["object"]["description"], "Keep this");
        assert_eq!(
            result["outgoingEdges"],
            serde_json::json!([bundle["versions"][1]["edges"][0]])
        );
        assert_eq!(
            result["incomingEdges"],
            serde_json::json!([bundle["versions"][1]["edges"][1]])
        );
        assert!(inspect(&bundle, "v2", "unknown").is_err());
        assert!(inspect(&bundle, "v3", "c").is_err());
    }

    #[test]
    fn classifies_new_logic_and_provenance_edges() {
        let nodes: Vec<_> = [
            "target",
            "decision",
            "evidence",
            "component",
            "service",
            "data",
            "session",
            "agent",
            "action",
        ]
        .into_iter()
        .map(|kind| serde_json::json!({"id":kind,"label":kind,"kind":kind}))
        .collect();
        let bundle = |from: &str, to: &str, relation: &str| {
            serde_json::to_vec(&serde_json::json!({
                "schemaVersion":1,
                "versions":[{
                    "id":"v1","label":"Version 1","nodes":nodes,
                    "edges":[{"from":from,"to":to,"type":relation}]
                }]
            }))
            .unwrap()
        };

        for (from, to, relation) in [
            ("component", "service", "dependsOn"),
            ("service", "data", "readsFrom"),
            ("component", "service", "calls"),
            ("target", "action", "documentedBy"),
            ("decision", "evidence", "documentedBy"),
            ("data", "evidence", "documentedBy"),
            ("action", "session", "recordedIn"),
            ("action", "agent", "performedBy"),
        ] {
            assert_eq!(validate(&bundle(from, to, relation)), Ok(()), "{relation}");
        }
        for (from, to, relation) in [
            ("action", "component", "documentedBy"),
            ("service", "agent", "documentedBy"),
            ("session", "action", "recordedIn"),
            ("action", "data", "recordedIn"),
            ("action", "session", "performedBy"),
            ("component", "agent", "performedBy"),
        ] {
            let error = validate(&bundle(from, to, relation)).unwrap_err();
            assert!(error.contains("invalid endpoint kinds"), "{error}");
        }
    }

    #[test]
    fn validates_version_graphs_and_rejects_invalid_references() {
        let version = serde_json::json!({
            "id":"v1",
            "label":"Version 1",
            "nodes":[{"id":"a","label":"A","kind":"story","description":"Kept in HTTP output"}],
            "edges":[{"from":"a","to":"a","type":"supportedBy"}],
        });
        let mut good = serde_json::json!({"schemaVersion":1,"versions":[version]});
        assert!(validate(&serde_json::to_vec(&good).unwrap()).is_err());

        good["versions"][0]["nodes"][0]["kind"] = "target".into();
        assert!(validate(&serde_json::to_vec(&good).unwrap()).is_ok());

        let mut other = good["versions"][0].clone();
        other["id"] = "v2".into();
        good["versions"].as_array_mut().unwrap().push(other);
        assert!(validate(&serde_json::to_vec(&good).unwrap()).is_ok());

        let mut bad = good.clone();
        bad["schemaVersion"] = 2.into();
        assert!(validate(&serde_json::to_vec(&bad).unwrap())
            .unwrap_err()
            .contains("schemaVersion"));

        let mut bad = good.clone();
        bad["versions"][0]["edges"][0]["to"] = "unknown".into();
        assert!(validate(&serde_json::to_vec(&bad).unwrap())
            .unwrap_err()
            .contains("unknown node"));

        let mut bad = good.clone();
        let node = bad["versions"][0]["nodes"][0].clone();
        bad["versions"][0]["nodes"]
            .as_array_mut()
            .unwrap()
            .push(node);
        assert!(validate(&serde_json::to_vec(&bad).unwrap())
            .unwrap_err()
            .contains("duplicate node"));

        let mut bad = good;
        bad["versions"][1]["id"] = "v1".into();
        assert!(validate(&serde_json::to_vec(&bad).unwrap())
            .unwrap_err()
            .contains("duplicate version"));
    }
}
