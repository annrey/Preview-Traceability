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

    // sinceVersion must survive validation: a snapshot id that is not a
    // single line can never be written into a confirmation.
    // Match the validator's single-line rule exactly: control characters
    // and the Unicode line separators all make a confirmation unsaveable.
    if snapshot
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
    {
        return Err(format!(
            "snapshot id {snapshot:?} cannot anchor a confirmation (must be single-line text)"
        ));
    }

    // Ambiguity guard: endpoints shared by edges of different types need an
    // explicit --type, or one approval would silently promote parallel links.
    if let (Some(from), Some(to), None) = (from, to, relation) {
        let mut types = edges
            .iter()
            .filter(|edge| {
                edge["from"].as_str() == Some(from) && edge["to"].as_str() == Some(to)
            })
            // Only candidates compete for the approval: a declared link at
            // the same endpoints cannot be promoted and must not force --type.
            .filter(|edge| {
                edge["confirmation"]["state"].as_str() != Some("confirmed")
                    && (edge["inferred"].as_bool() == Some(true)
                        || matches!(
                            edge["confirmation"]["state"].as_str(),
                            Some("unresolved") | Some("stale")
                        ))
            })
            .filter_map(|edge| edge["type"].as_str())
            .collect::<std::collections::HashSet<_>>();
        if types.len() > 1 {
            return Err(format!(
                "multiple link types exist between {from} and {to} ({}); name one with --type",
                types.drain().collect::<Vec<_>>().join(", ")
            ));
        }
    }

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
        // Only candidates need a decision: an edge neither importer-asserted
        // nor carrying an unresolved/stale review state already stands as
        // declared mapping, and confirming it is meaningless noise.
        let is_candidate = edge["inferred"].as_bool() == Some(true)
            || matches!(
                edge["confirmation"]["state"].as_str(),
                Some("unresolved") | Some("stale")
            );
        if !is_candidate {
            continue;
        }
        if edge["confirmation"]["state"].as_str() == Some("confirmed") {
            continue;
        }
        // Merge into the existing lifecycle object: an importer's note is the
        // only record of why the link was asserted and must survive the flip.
        let mut confirmation = edge["confirmation"].clone();
        if !confirmation.is_object() {
            confirmation = json!({});
        }
        confirmation["state"] = json!("confirmed");
        confirmation["sinceVersion"] = json!(snapshot);
        edge["confirmation"] = confirmation;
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
