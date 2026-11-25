use std::{
    collections::{HashMap, VecDeque},
    fmt,
};

use axum::{
    extract::{rejection::QueryRejection, Query, RawQuery, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};

use super::{
    bundle_selection_response, findings, project_index::valid_url_encoding, select_bundle, Bundle,
    Edge, NodeKind, Relation, ServerState,
};

const MAX_HOPS: u8 = 3;
const MAX_ITEMS: usize = 50;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ImpactResult<'a> {
    schema_version: u64,
    snapshot_id: &'a str,
    object_id: &'a str,
    items: Vec<ImpactItem<'a>>,
    total: usize,
    /// Objects reachable only through an unconfirmed link (inferred,
    /// unresolved, or stale). Listed separately, never counted as
    /// dependents, and never traversed past.
    candidates: Vec<ImpactItem<'a>>,
    candidates_total: usize,
    max_hops: u8,
}

#[derive(Serialize)]
struct ImpactItem<'a> {
    id: &'a str,
    label: &'a str,
    kind: &'a NodeKind,
    hops: u8,
}

#[derive(Debug)]
pub(super) enum ImpactError {
    InvalidQuery,
    MissingSnapshot,
    MissingObject,
    SnapshotNotFound,
    ObjectNotFound,
}

impl ImpactError {
    fn details(&self) -> (StatusCode, &'static str, &'static str) {
        match self {
            Self::InvalidQuery => (
                StatusCode::BAD_REQUEST,
                "invalid_query",
                "Pass one snapshot and one object query parameter.",
            ),
            Self::MissingSnapshot => (
                StatusCode::BAD_REQUEST,
                "missing_snapshot",
                "A snapshot ID is required.",
            ),
            Self::MissingObject => (
                StatusCode::BAD_REQUEST,
                "missing_object",
                "An object ID is required.",
            ),
            Self::SnapshotNotFound => (
                StatusCode::NOT_FOUND,
                "snapshot_not_found",
                "The selected snapshot was not found in the bundle.",
            ),
            Self::ObjectNotFound => (
                StatusCode::NOT_FOUND,
                "object_not_found",
                "The selected object was not found in the snapshot.",
            ),
        }
    }
}

impl fmt::Display for ImpactError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (_, code, message) = self.details();
        write!(f, "{code}: {message}")
    }
}

pub(super) fn trace<'a>(
    bundle: &'a Bundle,
    snapshot: Option<&str>,
    object: Option<&str>,
) -> Result<ImpactResult<'a>, ImpactError> {
    let snapshot = snapshot
        .filter(|id| !id.trim().is_empty())
        .ok_or(ImpactError::MissingSnapshot)?;
    let object = object
        .filter(|id| !id.trim().is_empty())
        .ok_or(ImpactError::MissingObject)?;
    let version = bundle
        .versions
        .iter()
        .find(|version| version.id == snapshot)
        .ok_or(ImpactError::SnapshotNotFound)?;
    let nodes: HashMap<_, _> = version
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node))
        .collect();
    let anchor = nodes
        .get(object)
        .ok_or(ImpactError::ObjectNotFound)?
        .id
        .as_str();

    // Graph edges point from each dependent to its prerequisite. Walk the
    // reverse direction, but only along declared or confirmed edges — an
    // unconfirmed link is a candidate relation, not a dependency.
    let mut reverse: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut unconfirmed: Vec<&Edge> = Vec::new();
    for edge in &version.edges {
        if matches!(
            edge.relation,
            Relation::DependsOn | Relation::Calls | Relation::ReadsFrom
        ) {
            if edge.is_unconfirmed() {
                unconfirmed.push(edge);
            } else {
                reverse
                    .entry(edge.to.as_str())
                    .or_default()
                    .push(edge.from.as_str());
            }
        }
    }
    let mut seen: HashMap<&str, u8> = HashMap::from([(anchor, 0)]);
    let mut queue = VecDeque::from([(anchor, 0)]);
    let mut items = Vec::new();
    while let Some((id, hops)) = queue.pop_front() {
        if hops == MAX_HOPS {
            continue;
        }
        for &dependent in reverse.get(id).into_iter().flatten() {
            if seen.contains_key(dependent) {
                continue;
            }
            seen.insert(dependent, hops + 1);
            if let Some(node) = nodes.get(dependent) {
                items.push(ImpactItem {
                    id: &node.id,
                    label: &node.label,
                    kind: &node.kind,
                    hops: hops + 1,
                });
                queue.push_back((dependent, hops + 1));
            }
        }
    }
    // Candidates: dependents one unconfirmed link away from the confirmed
    // set, at the nearest such hop. Traversal stops there — deeper
    // speculative chains are not reported at all.
    let mut candidate_hops: HashMap<&str, u8> = HashMap::new();
    for edge in unconfirmed {
        let dependent = edge.from.as_str();
        if seen.contains_key(dependent) {
            continue;
        }
        let Some(&hops) = seen.get(edge.to.as_str()) else {
            continue;
        };
        if hops + 1 > MAX_HOPS {
            continue;
        }
        candidate_hops
            .entry(dependent)
            .and_modify(|nearest| *nearest = (*nearest).min(hops + 1))
            .or_insert(hops + 1);
    }
    let mut candidates: Vec<_> = candidate_hops
        .into_iter()
        .filter_map(|(id, hops)| {
            nodes.get(id).map(|node| ImpactItem {
                id: &node.id,
                label: &node.label,
                kind: &node.kind,
                hops,
            })
        })
        .collect();
    items.sort_unstable_by_key(|item| (item.hops, item.id));
    candidates.sort_unstable_by_key(|item| (item.hops, item.id));
    let total = items.len();
    let candidates_total = candidates.len();
    items.truncate(MAX_ITEMS);
    candidates.truncate(MAX_ITEMS);
    Ok(ImpactResult {
        schema_version: 1,
        snapshot_id: &version.id,
        object_id: anchor,
        items,
        total,
        candidates,
        candidates_total,
        max_hops: MAX_HOPS,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ImpactParams {
    snapshot: Option<String>,
    object: Option<String>,
    bundle: Option<String>,
}

pub(super) async fn get_impact(
    State(state): State<ServerState>,
    RawQuery(raw): RawQuery,
    params: Result<Query<ImpactParams>, QueryRejection>,
) -> Response {
    let output = if raw
        .as_deref()
        .is_some_and(|query| !valid_url_encoding(query))
    {
        Err(ImpactError::InvalidQuery)
    } else {
        match params {
            Err(_) => Err(ImpactError::InvalidQuery),
            Ok(Query(params)) => {
                match select_bundle(&state, &findings::store_root(), params.bundle.as_deref()) {
                    Ok(bundle) => trace(
                        bundle.as_ref(),
                        params.snapshot.as_deref(),
                        params.object.as_deref(),
                    )
                    .map(|result| serde_json::to_value(result).unwrap()),
                    Err(error) => return bundle_selection_response(error),
                }
            }
        }
    };
    match output {
        Ok(result) => Json(result).into_response(),
        Err(error) => {
            let (status, code, message) = error.details();
            (
                status,
                Json(serde_json::json!({"error": {"code": code, "message": message}})),
            )
                .into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, to_value, Value};

    fn node(id: &str) -> Value {
        json!({"id":id,"label":id,"kind":"component","content":"not projected"})
    }
    fn edge(from: &str, to: &str, relation: &str) -> Value {
        json!({"from":from,"to":to,"type":relation})
    }
    fn version(id: &str, nodes: Vec<Value>, edges: Vec<Value>) -> Value {
        json!({"id":id,"label":id,"nodes":nodes,"edges":edges})
    }
    fn bundle(versions: Vec<Value>) -> Bundle {
        let value = json!({"schemaVersion":1,"versions":versions});
        super::super::validate(&serde_json::to_vec(&value).unwrap()).unwrap();
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn follows_only_reverse_logic_edges_and_uses_shortest_hops_in_the_snapshot() {
        let bundle = bundle(vec![
            version(
                "v1",
                [
                    "root",
                    "a",
                    "b",
                    "c",
                    "d",
                    "e",
                    "f",
                    "provenance",
                    "outbound",
                    "spec",
                    "deep",
                    "stale-link",
                    "resolved",
                ]
                .into_iter()
                .map(node)
                .collect(),
                vec![
                    edge("b", "root", "calls"),
                    edge("a", "root", "dependsOn"),
                    edge("a", "root", "dependsOn"),
                    edge("root", "a", "calls"),
                    edge("c", "a", "readsFrom"),
                    edge("c", "b", "dependsOn"),
                    edge("d", "c", "readsFrom"),
                    edge("d", "root", "readsFrom"),
                    edge("e", "c", "dependsOn"),
                    edge("f", "e", "dependsOn"),
                    edge("provenance", "root", "affects"),
                    edge("root", "outbound", "calls"),
                    json!({"from":"spec","to":"root","type":"calls","inferred":true}),
                    json!({"from":"spec","to":"a","type":"dependsOn","inferred":true}),
                    json!({"from":"deep","to":"spec","type":"dependsOn","inferred":true}),
                    json!({"from":"stale-link","to":"b","type":"readsFrom","confirmation":{"state":"stale"}}),
                    json!({"from":"resolved","to":"b","type":"calls","inferred":true,"confirmation":{"state":"confirmed"}}),
                ],
            ),
            version(
                "v2",
                vec![node("root"), node("elsewhere")],
                vec![edge("elsewhere", "root", "calls")],
            ),
        ]);
        let result = to_value(trace(&bundle, Some("v1"), Some("root")).unwrap()).unwrap();
        assert_eq!(
            result,
            json!({
                "schemaVersion":1,"snapshotId":"v1","objectId":"root","total":6,"maxHops":3,
                "items":[{"id":"a","label":"a","kind":"component","hops":1},
                         {"id":"b","label":"b","kind":"component","hops":1},
                         {"id":"d","label":"d","kind":"component","hops":1},
                         {"id":"c","label":"c","kind":"component","hops":2},
                         {"id":"resolved","label":"resolved","kind":"component","hops":2},
                         {"id":"e","label":"e","kind":"component","hops":3}],
                // `spec` hangs off the confirmed set by two inferred
                // links — reported once at the nearer hop. `stale-link`
                // is unconfirmed too; `deep` sits behind `spec` and is
                // not reported at all.
                "candidates":[{"id":"spec","label":"spec","kind":"component","hops":1},
                              {"id":"stale-link","label":"stale-link","kind":"component","hops":2}],
                "candidatesTotal":2
            })
        );
        assert!(matches!(
            trace(&bundle, Some("v1"), Some("elsewhere")),
            Err(ImpactError::ObjectNotFound)
        ));
        assert!(matches!(
            trace(&bundle, Some("missing"), Some("root")),
            Err(ImpactError::SnapshotNotFound)
        ));
    }

    #[test]
    fn caps_results_after_sorting_and_preserves_total() {
        let mut nodes = vec![node("root")];
        let mut edges = Vec::new();
        for i in (0..51).rev() {
            let id = format!("item-{i:02}");
            nodes.push(node(&id));
            edges.push(edge(&id, "root", "calls"));
        }
        let bundle = bundle(vec![version("v", nodes, edges)]);
        let result = trace(&bundle, Some("v"), Some("root")).unwrap();
        assert_eq!(result.total, 51);
        assert_eq!(result.items.len(), 50);
        assert_eq!(result.items[0].id, "item-00");
        assert_eq!(result.items[49].id, "item-49");
    }
}
