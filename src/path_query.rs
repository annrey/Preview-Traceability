use super::{bundle_selection_response, findings, select_bundle, Bundle, Relation, ServerState};
use axum::{
    extract::{rejection::QueryRejection, Query, RawQuery, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};

use super::project_index::valid_url_encoding;

pub(super) const MAX_HOPS: usize = 8;

// Breadth-first over recorded directed calls. Unconfirmed edges are only
// considered in the separate candidate pass, never in a declared path.
fn shortest<'a>(
    edges: &'a [super::Edge],
    from: &'a str,
    to: &str,
    max_hops: usize,
    include: impl Fn(&super::Edge) -> bool,
) -> Option<Vec<&'a super::Edge>> {
    if from == to {
        return None;
    }
    let mut outgoing = HashMap::<&str, Vec<&super::Edge>>::new();
    for edge in edges.iter().filter(|edge| include(edge)) {
        outgoing.entry(&edge.from).or_default().push(edge);
    }
    let mut parents = HashMap::<&str, Option<&super::Edge>>::from([(from, None)]);
    let mut queue = VecDeque::from([(from, 0)]);
    while let Some((node, depth)) = queue.pop_front() {
        if depth == max_hops {
            continue;
        }
        for &edge in outgoing.get(node).into_iter().flatten() {
            let next = edge.to.as_str();
            if let std::collections::hash_map::Entry::Vacant(entry) = parents.entry(next) {
                entry.insert(Some(edge));
                if next == to {
                    let mut path = Vec::with_capacity(depth + 1);
                    let mut cursor = next;
                    while let Some(edge) = parents[cursor] {
                        path.push(edge);
                        cursor = &edge.from;
                    }
                    path.reverse();
                    return Some(path);
                }
                queue.push_back((next, depth + 1));
            }
        }
    }
    None
}

pub(super) fn declared_dependency_path<'a>(
    edges: &'a [super::Edge],
    from: &'a str,
    to: &str,
) -> Option<Vec<&'a super::Edge>> {
    shortest(edges, from, to, MAX_HOPS, |edge| {
        matches!(edge.relation, Relation::Calls | Relation::DependsOn) && !edge.is_unconfirmed()
    })
}

pub(super) fn query(
    bundle: &Bundle,
    snapshot: &str,
    from: &str,
    to: &str,
    max_hops: usize,
) -> Result<Value, &'static str> {
    if !(1..=MAX_HOPS).contains(&max_hops)
        || [snapshot, from, to]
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
    let by_id: HashMap<_, _> = version
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node))
        .collect();
    if !by_id.contains_key(to) {
        return Err("object_not_found");
    }
    let explicit = shortest(&version.edges, from, to, max_hops, |edge| {
        edge.relation == Relation::Calls && !edge.is_unconfirmed()
    });
    let status = if explicit.is_some() {
        "found"
    } else if shortest(&version.edges, from, to, max_hops, |edge| edge.relation == Relation::Calls).is_some() {
        "inferred_only"
    } else {
        "no_path"
    };
    let mut nodes = Vec::new();
    let mut gaps = Vec::new();
    if let Some(path) = explicit.as_ref() {
        for node in std::iter::once(start).chain(path.iter().map(|edge| by_id[edge.to.as_str()])) {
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
        json!({"schemaVersion":1,"snapshotId":snapshot,"fromId":from,"toId":to,"maxHops":max_hops,
        "relation":"calls","status":status,"nodes":nodes,"edges":explicit.into_iter().flatten().map(|edge| {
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
    #[serde(rename = "maxHops")]
    max_hops: Option<usize>,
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
                    Ok(bundle) => query(
                        bundle.as_ref(),
                        &p.snapshot,
                        &p.from,
                        &p.to,
                        p.max_hops.unwrap_or(1),
                    ),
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
            query(&b, "v1", "a", "b", 1).unwrap()["status"],
            "inferred_only"
        );
        assert_eq!(query(&b, "v1", "b", "a", 1).unwrap()["status"], "no_path");
        assert_eq!(query(&b, "v1", "a", "c", 1), Err("object_not_found"));
        assert_eq!(query(&b, "missing", "a", "b", 1), Err("snapshot_not_found"));
        assert_eq!(query(&b, "v1", "a", "b", 1).unwrap()["edges"], json!([]));
    }

    #[test]
    fn bounded_path_preserves_declared_hops_and_reports_candidate_only_routes() {
        let b = bundle(
            json!({"schemaVersion":1,"versions":[{"id":"v","label":"V","nodes":[
                {"id":"a","label":"Panel","kind":"target"},
                {"id":"b","label":"Route","kind":"service"},
                {"id":"c","label":"Core","kind":"service"},
                {"id":"d","label":"Candidate","kind":"service"}
            ],"edges":[
                {"from":"a","to":"c","type":"calls","inferred":true},
                {"from":"a","to":"b","type":"calls","note":"declared first"},
                {"from":"b","to":"a","type":"calls"},
                {"from":"b","to":"c","type":"calls","note":"declared second"},
                {"from":"c","to":"d","type":"calls","inferred":true}
            ]}]}),
        );
        assert_eq!(
            query(&b, "v", "a", "c", 1).unwrap()["status"],
            "inferred_only"
        );
        let result = query(&b, "v", "a", "c", 2).unwrap();
        assert_eq!(result["status"], "found");
        assert_eq!(result["nodes"][1]["id"], "b");
        assert_eq!(result["edges"][0]["note"], "declared first");
        assert_eq!(result["edges"][1]["note"], "declared second");
        assert_eq!(
            query(&b, "v", "a", "d", 2).unwrap()["status"],
            "inferred_only"
        );
        assert_eq!(query(&b, "v", "c", "a", 8).unwrap()["status"], "no_path");
        assert_eq!(query(&b, "v", "a", "d", 9), Err("invalid_query"));
    }

    #[test]
    fn reports_the_recorded_link_with_its_note() {
        let b = bundle(
            json!({"schemaVersion":1,"versions":[{"id":"v","label":"V","nodes":[{"id":"a","label":"A","kind":"target"},{"id":"b","label":"B","kind":"service"}],"edges":[{"from":"a","to":"b","type":"calls","note":"reviewer flagged this hop"}]}]}),
        );
        let edges = &query(&b, "v", "a", "b", 1).unwrap()["edges"];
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
        let result = query(&b, "v", "a", "b", 1).unwrap();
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
        let result = query(&b, "v", "c", "d", 1).unwrap();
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
