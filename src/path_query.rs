use super::{item_by_id, project_index::valid_url_encoding, ServerState};
use axum::{
    extract::{rejection::QueryRejection, Query, RawQuery, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

// This intentionally answers exactly one directed calls hop, not a general reachability query.
pub(super) fn query(
    bundle: &Value,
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
    let version = item_by_id(&bundle["versions"], snapshot).ok_or("snapshot_not_found")?;
    let start = item_by_id(&version["nodes"], from).ok_or("object_not_found")?;
    let end = item_by_id(&version["nodes"], to).ok_or("object_not_found")?;
    let edges = version["edges"].as_array().ok_or("invalid_bundle")?;
    let matching =
        |edge: &&Value| edge["from"] == from && edge["to"] == to && edge["type"] == "calls";
    // Unconfirmed = importer-asserted (inferred) without an explicit
    // confirmation, or confirmation.state unresolved/stale.
    let unconfirmed = |edge: &Value| match edge["confirmation"]["state"].as_str() {
        Some(state) => state != "confirmed",
        None => edge["inferred"] == true,
    };
    let explicit = edges.iter().filter(matching).find(|edge| !unconfirmed(edge));
    let inferred = edges.iter().filter(matching).any(unconfirmed);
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
            let mut projected = json!({"id":node["id"],"label":node["label"],"kind":node["kind"]});
            let mut has_anchor = false;
            if let Some(source) = node.get("source").filter(|s| !s.is_null()) {
                projected["source"] = source.clone();
                has_anchor = true;
            }
            if let Some(links) = node
                .get("codeLinks")
                .and_then(|links| links.as_array())
                .filter(|links| !links.is_empty())
            {
                projected["codeLinks"] = json!(links);
                has_anchor = true;
            }
            if !has_anchor {
                gaps.push(json!({"nodeId":node["id"],"kind":"source_not_provided"}));
            }
            nodes.push(projected);
        }
        gaps.push(json!({"kind":"supporting_evidence_not_assessed"}));
    }
    Ok(
        json!({"schemaVersion":1,"snapshotId":snapshot,"fromId":from,"toId":to,"maxHops":1,
        "relation":"calls","status":status,"nodes":nodes,"edges":explicit.into_iter().collect::<Vec<_>>(),"gaps":gaps}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Params {
    snapshot: String,
    from: String,
    to: String,
}

pub(super) async fn get_path(
    State(state): State<ServerState>,
    RawQuery(raw): RawQuery,
    params: Result<Query<Params>, QueryRejection>,
) -> Response {
    let response = (|| {
        if raw.as_deref().is_some_and(|q| !valid_url_encoding(q)) {
            return Err("invalid_query");
        }
        let Query(p) = params.map_err(|_| "invalid_query")?;
        let bundle: Value = serde_json::from_slice(&state.bytes).map_err(|_| "invalid_bundle")?;
        query(&bundle, &p.snapshot, &p.from, &p.to)
    })();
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
    #[test]
    fn distinguishes_absent_inferred_and_wrong_snapshot() {
        let b = json!({"versions":[{"id":"v1","nodes":[{"id":"a","label":"A","kind":"target"},{"id":"b","label":"B","kind":"service"}],"edges":[{"from":"a","to":"b","type":"calls","inferred":true}]},{"id":"v2","nodes":[{"id":"c"}],"edges":[]}]});
        assert_eq!(
            query(&b, "v1", "a", "b").unwrap()["status"],
            "inferred_only"
        );
        assert_eq!(query(&b, "v1", "b", "a").unwrap()["status"], "no_path");
        assert_eq!(query(&b, "v1", "a", "c"), Err("object_not_found"));
        assert_eq!(query(&b, "missing", "a", "b"), Err("snapshot_not_found"));
        assert_eq!(query(&b, "v1", "a", "b").unwrap()["edges"], json!([]));
    }
}
