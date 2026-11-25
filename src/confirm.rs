//! Confirm workflow: a reviewer promotes unconfirmed links to confirmed.
//! The bundle is edited as a JSON value tree — never through the typed
//! structs — so unknown fields and hand-authored formatting survive the
//! round trip. Confirmation records the review lifecycle; it never rewrites
//! the `inferred` origin flag, preserving where the link came from.

use serde_json::{json, Value};

/// Confirm matching edges in one snapshot of the bundle.
///
/// `from`/`to`/`relation` are exact matches on the edge's endpoints and
/// type; `all_inferred` instead confirms every edge still unconfirmed in
/// the snapshot. Returns the number of edges whose state changed. Edges
/// already confirmed are left untouched — re-confirming is not a change.
pub fn confirm_edges(
    bundle: &mut Value,
    snapshot: &str,
    from: Option<&str>,
    to: Option<&str>,
    relation: Option<&str>,
    all_inferred: bool,
) -> Result<usize, String> {
    let versions = bundle["versions"]
        .as_array_mut()
        .ok_or("bundle versions must be an array")?;
    let version = versions
        .iter_mut()
        .find(|version| version["id"].as_str() == Some(snapshot))
        .ok_or_else(|| format!("no snapshot {snapshot} in this bundle"))?;
    let edges = version["edges"]
        .as_array_mut()
        .ok_or_else(|| format!("snapshot {snapshot} edges must be an array"))?;

    let mut changed = 0;
    for edge in edges.iter_mut() {
        let matches_endpoints = match (from, to) {
            (Some(from), Some(to)) => {
                edge["from"].as_str() == Some(from) && edge["to"].as_str() == Some(to)
            }
            _ => false,
        };
        let matches_type = match relation {
            Some(relation) => edge["type"].as_str() == Some(relation),
            None => true,
        };
        if !(all_inferred || (matches_endpoints && matches_type)) {
            continue;
        }
        if all_inferred && !matches_endpoints && (from.is_some() || to.is_some()) {
            continue;
        }
        let state = edge["confirmation"]["state"].as_str();
        if state == Some("confirmed") {
            continue;
        }
        edge["confirmation"] = json!({
            "state": "confirmed",
            "sinceVersion": snapshot,
        });
        changed += 1;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle() -> Value {
        json!({
            "schemaVersion": 1,
            "versions": [{
                "id": "scan",
                "label": "draft",
                "nodes": [
                    {"id": "module:a.ts", "label": "a", "kind": "service"},
                    {"id": "module:b.ts", "label": "b", "kind": "service"},
                    {"id": "module:c.ts", "label": "c", "kind": "service"},
                ],
                "edges": [
                    {"from": "module:a.ts", "to": "module:b.ts", "type": "dependsOn", "inferred": true},
                    {"from": "module:b.ts", "to": "module:c.ts", "type": "dependsOn", "inferred": true},
                ],
                "customUnknownField": {"preserved": true},
            }],
        })
    }

    #[test]
    fn confirms_one_edge_and_preserves_unknown_fields() {
        let mut bundle = bundle();
        let changed = confirm_edges(
            &mut bundle,
            "scan",
            Some("module:a.ts"),
            Some("module:b.ts"),
            Some("dependsOn"),
            false,
        )
        .unwrap();
        assert_eq!(changed, 1);
        let edges = bundle["versions"][0]["edges"].as_array().unwrap();
        assert_eq!(edges[0]["confirmation"]["state"], json!("confirmed"));
        assert_eq!(edges[0]["confirmation"]["sinceVersion"], json!("scan"));
        // The inferred origin flag stays — confirmation never rewrites origin.
        assert_eq!(edges[0]["inferred"], json!(true));
        assert!(edges[1]["confirmation"].is_null());
        assert_eq!(
            bundle["versions"][0]["customUnknownField"],
            json!({"preserved": true})
        );
    }

    #[test]
    fn all_inferred_confirms_everything_once() {
        let mut bundle = bundle();
        let changed = confirm_edges(&mut bundle, "scan", None, None, None, true).unwrap();
        assert_eq!(changed, 2);
        let again = confirm_edges(&mut bundle, "scan", None, None, None, true).unwrap();
        assert_eq!(again, 0, "re-confirming is not a change");
    }

    #[test]
    fn unknown_snapshot_is_an_error() {
        let mut bundle = bundle();
        assert!(confirm_edges(&mut bundle, "nope", None, None, None, true).is_err());
    }

    #[test]
    fn type_mismatch_confirms_nothing() {
        let mut bundle = bundle();
        let changed = confirm_edges(
            &mut bundle,
            "scan",
            Some("module:a.ts"),
            Some("module:b.ts"),
            Some("calls"),
            false,
        )
        .unwrap();
        assert_eq!(changed, 0);
    }
}
