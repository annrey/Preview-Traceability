use std::{
    collections::{HashMap, HashSet},
    env, fs, io,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use axum::{
    body::Bytes, extract::State, http::header::CONTENT_TYPE, response::IntoResponse, routing::get,
    Router,
};
use serde::Deserialize;
use tower_http::services::ServeDir;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bundle {
    schema_version: u64,
    versions: Vec<Version>,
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

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut args = env::args_os().skip(1);
    let path = args
        .next()
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("examples/demo.bundle.json"));
    if args.next().is_some() {
        return Err("usage: preview-provenance [bundle.json]".into());
    }
    let bytes = fs::read(&path)
        .map_err(|e| io::Error::new(e.kind(), format!("could not read {}: {e}", path.display())))?;
    validate(&bytes).map_err(|e| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid bundle {}: {e}", path.display()),
        )
    })?;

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
    use super::validate;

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
