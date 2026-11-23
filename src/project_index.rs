use std::fmt;

use axum::{
    extract::{rejection::QueryRejection, Query, RawQuery, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};

use super::{Bundle, Node, NodeKind, ServerState};

const MAX_ITEMS: usize = 50;
const MAX_QUERY_CHARS: usize = 128;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct IndexResult<'a> {
    schema_version: u64,
    snapshot_id: &'a str,
    query: String,
    total: usize,
    items: Vec<IndexItem<'a>>,
}

#[derive(Serialize)]
struct IndexItem<'a> {
    id: &'a str,
    label: &'a str,
    kind: &'a NodeKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<&'a str>,
}

#[derive(Debug)]
pub(super) enum IndexError {
    InvalidQuery,
    MissingSnapshot,
    SnapshotNotFound,
}

impl IndexError {
    fn details(&self) -> (StatusCode, &'static str, &'static str) {
        match self {
            Self::InvalidQuery => (
                StatusCode::BAD_REQUEST,
                "invalid_query",
                "Pass one snapshot and at most one q (up to 128 characters).",
            ),
            Self::MissingSnapshot => (
                StatusCode::BAD_REQUEST,
                "missing_snapshot",
                "A snapshot ID is required.",
            ),
            Self::SnapshotNotFound => (
                StatusCode::NOT_FOUND,
                "snapshot_not_found",
                "The selected snapshot was not found in the bundle.",
            ),
        }
    }
}

impl fmt::Display for IndexError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (_, code, message) = self.details();
        write!(f, "{code}: {message}")
    }
}

fn source_label(node: &Node) -> Option<&str> {
    node.source
        .as_ref()?
        .as_str()
        .filter(|label| {
            !label
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
        })
        .map(str::trim)
        .filter(|label| !label.is_empty() && label.chars().take(257).count() <= 256)
}

pub(super) fn search<'a>(
    bundle: &'a Bundle,
    snapshot: Option<&str>,
    query: Option<&str>,
) -> Result<IndexResult<'a>, IndexError> {
    let query = query.unwrap_or_default();
    if query.chars().take(MAX_QUERY_CHARS + 1).count() > MAX_QUERY_CHARS {
        return Err(IndexError::InvalidQuery);
    }
    let query = query.trim();
    let snapshot = snapshot
        .filter(|id| !id.trim().is_empty())
        .ok_or(IndexError::MissingSnapshot)?;
    let version = bundle
        .versions
        .iter()
        .find(|version| version.id == snapshot)
        .ok_or(IndexError::SnapshotNotFound)?;
    let folded = query.to_lowercase();

    let mut results: Vec<_> = version
        .nodes
        .iter()
        .filter_map(|node| {
            let source = source_label(node);
            let id = node.id.to_lowercase();
            let exact = id == folded;
            (folded.is_empty()
                || id.contains(&folded)
                || node.label.to_lowercase().contains(&folded)
                || source.is_some_and(|label| label.to_lowercase().contains(&folded)))
            .then_some((
                !exact,
                IndexItem {
                    id: &node.id,
                    label: &node.label,
                    kind: &node.kind,
                    source,
                },
            ))
        })
        .collect();
    results.sort_unstable_by_key(|(not_exact, item)| (*not_exact, item.id));
    let total = results.len();
    Ok(IndexResult {
        schema_version: 1,
        snapshot_id: &version.id,
        query: query.into(),
        total,
        items: results
            .into_iter()
            .take(MAX_ITEMS)
            .map(|(_, item)| item)
            .collect(),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct IndexParams {
    snapshot: Option<String>,
    q: Option<String>,
}

// serde_urlencoded accepts malformed escapes and replaces invalid UTF-8.
pub(super) fn valid_url_encoding(query: &str) -> bool {
    let mut raw = query.bytes();
    let mut decoded = Vec::with_capacity(query.len());
    let hex = |byte: u8| (byte as char).to_digit(16).map(|n| n as u8);
    while let Some(byte) = raw.next() {
        if byte == b'%' {
            match (raw.next().and_then(hex), raw.next().and_then(hex)) {
                (Some(hi), Some(lo)) => decoded.push(hi << 4 | lo),
                _ => return false,
            }
        } else {
            decoded.push(byte);
        }
    }
    std::str::from_utf8(&decoded).is_ok()
}

pub(super) async fn get_index(
    State(state): State<ServerState>,
    RawQuery(raw): RawQuery,
    params: Result<Query<IndexParams>, QueryRejection>,
) -> Response {
    let output = if raw
        .as_deref()
        .is_some_and(|query| !valid_url_encoding(query))
    {
        Err(IndexError::InvalidQuery)
    } else {
        params
            .map_err(|_| IndexError::InvalidQuery)
            .and_then(|Query(params)| {
                search(
                    &state.bundle,
                    params.snapshot.as_deref(),
                    params.q.as_deref(),
                )
            })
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
    use serde_json::{json, to_value};

    #[test]
    fn sorts_limits_and_projects_only_display_fields() {
        let mut nodes = vec![
            json!({"id":"z","label":"Example","kind":"target","source":" Selected reference ","content":"Private excerpt","description":"Private note","status":"supported"}),
            json!({"id":"a","label":"z details","kind":"service","source":"Multiline\nHidden source"}),
        ];
        nodes.extend(
            (0..55).map(|i| json!({"id":format!("m{i:02}"),"label":"extra","kind":"data"})),
        );
        let bundle: Bundle = serde_json::from_value(json!({
            "schemaVersion":1,
            "versions":[{"id":"v","label":"Test","nodes":nodes,"edges":[]}]
        }))
        .unwrap();
        let review = |query| to_value(search(&bundle, Some("v"), query).unwrap()).unwrap();
        let overview = review(None);
        assert_eq!(overview["total"], 57);
        assert_eq!(overview["items"].as_array().unwrap().len(), 50);
        assert_eq!(
            overview["items"][0],
            json!({"id":"a","label":"z details","kind":"service"})
        );

        let found = review(Some(" Z "));
        assert_eq!(found["query"], "Z");
        assert_eq!(
            found["items"][0],
            json!({"id":"z","label":"Example","kind":"target","source":"Selected reference"})
        );
        assert_eq!(found["items"][1]["id"], "a");
        assert_eq!(review(Some("sElEcTeD rEfErEnCe"))["total"], 1);
        for query in ["private excerpt", "private note", "hidden source"] {
            assert_eq!(review(Some(query))["total"], 0);
        }
        assert!(matches!(
            search(&bundle, Some(" v"), None),
            Err(IndexError::SnapshotNotFound)
        ));
        assert!(matches!(
            search(&bundle, Some("v"), Some(&"é".repeat(129))),
            Err(IndexError::InvalidQuery)
        ));
    }

    #[test]
    fn rejects_malformed_url_encoding() {
        assert!(valid_url_encoding("snapshot=v&q=%E4%B8%AD%2B"));
        for query in ["q=%FF", "q=%", "q=%AG"] {
            assert!(!valid_url_encoding(query));
        }
    }
}
