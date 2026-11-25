use super::{bundle_selection_response, findings, select_bundle, Bundle, Relation, ServerState};
use axum::{
    extract::{rejection::QueryRejection, Query, RawQuery, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::project_index::valid_url_encoding;

// This intentionally answers exactly one directed calls hop, not a general reachability query.
// CLI and HTTP share this same typed, already-validated snapshot.
pub(super) fn query(
    bundle: &Bundle,
    snapshot: &str,
    from: &str,
    to: &str,
) -> Result<Value, &'static str> {
    if [snapshot, from, to]
        .iter()
        .any(|s| s.trim().is_empty() || s.chars().count() > 128)
    {
        return Err("invalid_query");
    }
    let version = bundle
        .versions
        .iter()
        .find(|version| version.id == snapshot)
        .ok_or("snapshot_not_found")?;
    let start = version
        .nodes
        .iter()
        .find(|node| node.id == from)
        .ok_or("object_not_found")?;
    let end = version
        .nodes
        .iter()
        .find(|node| node.id == to)
        .ok_or("object_not_found")?;
    let matching = |edge: &&super::Edge| {
        edge.from == from && edge.to == to && edge.relation == Relation::Calls
    };
    // Shared rule with `Edge::is_unconfirmed` and the frontend `edgeState`:
    // importer-asserted (inferred) without confirmation, or an explicit
    // unresolved/stale confirmation state.
    let explicit = version
        .edges
        .iter()
        .filter(matching)
        .find(|edge| !edge.is_unconfirmed());
    let inferred = version
        .edges
        .iter()
        .filter(matching)
        .any(|edge| edge.is_unconfirmed());
    let status = if explicit.is_some() {
        "found"
    } else if inferred {
        "inferred_only"
    } else {
        "no_path"
    };
    let mut nodes = Vec::new();
    let mut gaps = Vec::new();
    if explicit.is_some() {
        for node in [start, end] {
            let mut projected = json!({"id":node.id,"label":node.label,"kind":node.kind});
            let mut has_anchor = false;
            // Shared locator rule with `Node::has_locator`: a bounded
            // single-line source label or at least one codeLinks entry.
            // An empty string or non-string source does not count.
            if let Some(source) = node.display_source() {
                projected["source"] = json!(source);
                has_anchor = true;
            }
            if let Some(links) = node.code_links.as_ref().filter(|links| !links.is_empty()) {
                projected["codeLinks"] = json!(links);
                has_anchor = true;
            }
            if !has_anchor {
                gaps.push(json!({"nodeId":node.id,"kind":"source_not_provided"}));
            }
            nodes.push(projected);
        }
        gaps.push(json!({"kind":"supporting_evidence_not_assessed"}));
    }
    Ok(
        json!({"schemaVersion":1,"snapshotId":snapshot,"fromId":from,"toId":to,"maxHops":1,
        "relation":"calls","status":status,"nodes":nodes,"edges":explicit.into_iter().map(|edge| {
            let mut projected = serde_json::to_value(edge).unwrap();
            // `note` stays out of review output but belongs to the
            // recorded link this query reports.
            if let Some(note) = &edge.note {
                projected["note"] = json!(note);
            }
            projected
        }).collect::<Vec<_>>(),"gaps":gaps}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Params {
    snapshot: String,
    from: String,
    to: String,
    bundle: Option<String>,
}

pub(super) async fn get_path(
    State(state): State<ServerState>,
    RawQuery(raw): RawQuery,
    params: Result<Query<Params>, QueryRejection>,
) -> Response {
    let response = if raw.as_deref().is_some_and(|q| !valid_url_encoding(q)) {
        Err("invalid_query")
    } else {
        match params {
            Err(_) => Err("invalid_query"),
            Ok(Query(p)) => {
                match select_bundle(&state, &findings::store_root(), p.bundle.as_deref()) {
                    Ok(bundle) => query(bundle.as_ref(), &p.snapshot, &p.from, &p.to),
                    Err(error) => return bundle_selection_response(error),
                }
            }
        }
    };
    match response {
        Ok(result) => Json(result).into_response(),
        Err(code) => (
            if code == "invalid_query" {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::NOT_FOUND
            },
            Json(json!({"error":{"code":code}})),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bundle(value: Value) -> Bundle {
        let bytes = serde_json::to_vec(&value).unwrap();
        super::super::validate(&bytes).unwrap();
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn distinguishes_absent_inferred_and_wrong_snapshot() {
        let b = bundle(
            json!({"schemaVersion":1,"versions":[{"id":"v1","label":"V1","nodes":[{"id":"a","label":"A","kind":"target"},{"id":"b","label":"B","kind":"service"}],"edges":[{"from":"a","to":"b","type":"calls","inferred":true}]},{"id":"v2","label":"V2","nodes":[{"id":"c","label":"C","kind":"data"}],"edges":[]}]}),
        );
        assert_eq!(
            query(&b, "v1", "a", "b").unwrap()["status"],
            "inferred_only"
        );
        assert_eq!(query(&b, "v1", "b", "a").unwrap()["status"], "no_path");
        assert_eq!(query(&b, "v1", "a", "c"), Err("object_not_found"));
        assert_eq!(query(&b, "missing", "a", "b"), Err("snapshot_not_found"));
        assert_eq!(query(&b, "v1", "a", "b").unwrap()["edges"], json!([]));
    }

    #[test]
    fn reports_the_recorded_link_with_its_note() {
        let b = bundle(
            json!({"schemaVersion":1,"versions":[{"id":"v","label":"V","nodes":[{"id":"a","label":"A","kind":"target"},{"id":"b","label":"B","kind":"service"}],"edges":[{"from":"a","to":"b","type":"calls","note":"reviewer flagged this hop"}]}]}),
        );
        let edges = &query(&b, "v", "a", "b").unwrap()["edges"];
        assert_eq!(edges[0]["note"], "reviewer flagged this hop");
        assert_eq!(edges[0]["from"], "a");
    }

    #[test]
    fn only_displayable_sources_and_nonempty_code_links_count_as_locators() {
        let b = bundle(
            json!({"schemaVersion":1,"versions":[{"id":"v","label":"V","nodes":[
            {"id":"a","label":"A","kind":"target","source":"  "},
            {"id":"b","label":"B","kind":"service","source":{"file":"x"}},
            {"id":"c","label":"C","kind":"service","source":" src/lib.rs ","codeLinks":[]},
            {"id":"d","label":"D","kind":"service","codeLinks":[{"path":"src/d.rs","symbol":"run"}]},
            {"id":"e","label":"E","kind":"service"}
        ],"edges":[{"from":"a","to":"b","type":"calls"},{"from":"c","to":"d","type":"calls"},{"from":"a","to":"e","type":"calls"}]}]}),
        );
        // Blank string and object sources are not locators: both ends gap.
        let result = query(&b, "v", "a", "b").unwrap();
        assert_eq!(result["status"], "found");
        assert_eq!(
            result["gaps"],
            json!([
                {"nodeId":"a","kind":"source_not_provided"},
                {"nodeId":"b","kind":"source_not_provided"},
                {"kind":"supporting_evidence_not_assessed"}
            ])
        );
        assert_eq!(result["nodes"][0].get("source"), None);
        assert_eq!(result["nodes"][1].get("source"), None);
        // A bounded single-line source is projected trimmed; empty
        // codeLinks does not count.
        let result = query(&b, "v", "c", "d").unwrap();
        assert_eq!(result["nodes"][0]["source"], "src/lib.rs");
        assert_eq!(
            result["nodes"][1]["codeLinks"],
            json!([{"path":"src/d.rs","symbol":"run"}])
        );
        assert_eq!(
            result["gaps"],
            json!([{"kind":"supporting_evidence_not_assessed"}])
        );
    }
}
