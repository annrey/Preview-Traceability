use serde_json::Value;

#[derive(Clone, Debug, PartialEq)]
pub struct ArtifactObject {
    pub node_id: String,
    pub label: String,
    pub context_label: Option<String>,
    pub description: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct SourceSymbol {
    pub node_id: String,
    pub label: String,
    pub context_label: Option<String>,
    pub description: Option<String>,
    pub path: String,
    pub symbol: String,
    pub language: Option<String>,
    pub revision: Option<String>,
    pub visible_text: Option<String>,
    pub controls: Option<String>,
    pub events: Option<String>,
    pub serialization: Option<String>,
    pub depends_on: BTreeSet<String>,
    pub depended_by: BTreeSet<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RankedCandidate {
    pub object_id: String,
    pub source_node_id: String,
    pub path: String,
    pub symbol: String,
    pub revision: Option<String>,
    pub score: f32,
    pub matched_fields: Vec<String>,
    pub competing_elsewhere: bool,
    pub close_alternative: bool,
}

pub trait Embedder {
    fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String>;
}

use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

fn version<'a>(bundle: &'a Value, snapshot: &str) -> Result<&'a Value, String> {
    bundle["versions"]
        .as_array()
        .and_then(|versions| {
            versions
                .iter()
                .find(|version| version["id"].as_str() == Some(snapshot))
        })
        .ok_or_else(|| format!("no snapshot {snapshot} in bundle"))
}

fn optional_text(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .map(str::to_owned)
}

/// Extract visible objects for ranking. Capture hotspots are the preferred
/// artifact sketch because they identify what was actually visible; without
/// a capture, target/component nodes are the bounded fallback.
pub fn artifact_objects(bundle: &Value, snapshot: &str) -> Result<Vec<ArtifactObject>, String> {
    let version = version(bundle, snapshot)?;
    let hotspot_ids: BTreeSet<&str> = version["capture"]["hotspots"]
        .as_array()
        .map(|hotspots| {
            hotspots
                .iter()
                .filter_map(|hotspot| hotspot["nodeId"].as_str())
                .collect()
        })
        .unwrap_or_default();
    if !version["capture"].is_null() && hotspot_ids.is_empty() {
        return Err(format!(
            "capture in snapshot {snapshot} has no hotspots to anchor visible objects"
        ));
    }
    let nodes = version["nodes"]
        .as_array()
        .ok_or("snapshot nodes must be an array")?;
    Ok(nodes
        .iter()
        .filter_map(|node| {
            let id = node["id"].as_str()?;
            let kind = node["kind"].as_str().unwrap_or("");
            let include = if hotspot_ids.is_empty() {
                matches!(kind, "target" | "component")
            } else {
                hotspot_ids.contains(id)
            };
            include.then(|| ArtifactObject {
                node_id: id.to_string(),
                label: node["label"].as_str().unwrap_or("").to_string(),
                context_label: optional_text(&node["contextLabel"]),
                description: optional_text(&node["description"]),
            })
        })
        .collect())
}

/// Extract implementation symbols from structured codeLinks. Each link is a
/// separate pairing input because revision and symbol are per-link facts.
pub fn source_symbols(bundle: &Value, snapshot: &str) -> Result<Vec<SourceSymbol>, String> {
    let version = version(bundle, snapshot)?;
    let nodes = version["nodes"]
        .as_array()
        .ok_or("snapshot nodes must be an array")?;
    let mut depends_on: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut depended_by: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    if let Some(edges) = version["edges"].as_array() {
        for edge in edges {
            if edge["type"].as_str() != Some("dependsOn") {
                continue;
            }
            let (Some(from), Some(to)) = (edge["from"].as_str(), edge["to"].as_str()) else {
                continue;
            };
            depends_on
                .entry(from.to_string())
                .or_default()
                .insert(to.to_string());
            depended_by
                .entry(to.to_string())
                .or_default()
                .insert(from.to_string());
        }
    }
    let mut out = Vec::new();
    for node in nodes {
        let Some(node_id) = node["id"].as_str() else {
            continue;
        };
        let Some(links) = node["codeLinks"].as_array() else {
            continue;
        };
        for link in links {
            let (Some(path), Some(symbol)) = (link["path"].as_str(), link["symbol"].as_str())
            else {
                return Err(format!(
                    "node {node_id} has a codeLink without path or symbol"
                ));
            };
            out.push(SourceSymbol {
                node_id: node_id.to_string(),
                label: node["label"].as_str().unwrap_or("").to_string(),
                context_label: optional_text(&node["contextLabel"]),
                description: optional_text(&node["description"]),
                path: path.to_string(),
                symbol: symbol.to_string(),
                language: optional_text(&link["language"]),
                revision: optional_text(&link["revision"]),
                visible_text: optional_text(&node["pluginData"]["scan.visibletext"]),
                controls: optional_text(&node["pluginData"]["scan.controls"]),
                events: optional_text(&node["pluginData"]["scan.events"]),
                serialization: optional_text(&node["pluginData"]["scan.serialization"]),
                depends_on: depends_on.get(node_id).cloned().unwrap_or_default(),
                depended_by: depended_by.get(node_id).cloned().unwrap_or_default(),
            });
        }
    }
    Ok(out)
}

/// Stable digest of the exact artifact/source sketches, independent of input order.
pub fn canonical_input_digest(artifacts: &[ArtifactObject], sources: &[SourceSymbol]) -> String {
    let mut artifact_rows: Vec<_> = artifacts
        .iter()
        .map(|object| {
            serde_json::json!([
                object.node_id,
                object.label,
                object.context_label,
                object.description
            ])
        })
        .collect();
    let mut source_rows: Vec<_> = sources
        .iter()
        .map(|source| {
            serde_json::json!([
                source.node_id,
                source.label,
                source.context_label,
                source.description,
                source.path,
                source.symbol,
                source.language,
                source.revision,
                source.visible_text,
                source.controls,
                source.events,
                source.serialization,
                source.depends_on,
                source.depended_by
            ])
        })
        .collect();
    artifact_rows.sort_by_key(|row| row.to_string());
    source_rows.sort_by_key(|row| row.to_string());
    let canonical =
        serde_json::json!({"artifacts": artifact_rows, "sources": source_rows}).to_string();
    let digest = Sha256::digest(canonical.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn tokens(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for chunk in text.split(|c: char| !c.is_alphanumeric()) {
        let mut start = 0;
        let mut previous_lower = false;
        for (index, c) in chunk.char_indices() {
            let boundary = c.is_uppercase() && previous_lower;
            if boundary {
                let token = chunk[start..index].to_ascii_lowercase();
                if !token.is_empty() {
                    out.insert(token);
                }
                start = index;
            }
            previous_lower = c.is_lowercase() || c.is_numeric();
        }
        let token = chunk[start..].to_ascii_lowercase();
        if !token.is_empty() {
            out.insert(token);
        }
    }
    out
}

fn overlap(a: &str, b: &str) -> bool {
    let a = tokens(a);
    let b = tokens(b);
    !a.is_disjoint(&b)
}

fn matched_fields(object: &ArtifactObject, source: &SourceSymbol) -> Vec<String> {
    let object_fields = [
        ("label", object.label.as_str()),
        (
            "contextLabel",
            object.context_label.as_deref().unwrap_or(""),
        ),
        ("description", object.description.as_deref().unwrap_or("")),
    ];
    let source_fields = [
        ("label", source.label.as_str()),
        ("path", source.path.as_str()),
        ("symbol", source.symbol.as_str()),
    ];
    let mut out = Vec::new();
    for (object_name, object_text) in object_fields {
        for (source_name, source_text) in source_fields {
            if !object_text.is_empty()
                && !source_text.is_empty()
                && overlap(object_text, source_text)
            {
                out.push(format!("{object_name}<->{source_name}"));
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

fn object_text(object: &ArtifactObject) -> String {
    [
        Some(object.label.as_str()),
        object.context_label.as_deref(),
        object.description.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" ")
}

fn source_text(source: &SourceSymbol) -> String {
    [
        Some(source.label.as_str()),
        source.context_label.as_deref(),
        Some(source.symbol.as_str()),
        Some(source.path.as_str()),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" ")
}

fn comma_values(value: Option<&str>) -> BTreeSet<String> {
    value
        .map(|value| {
            value
                .split(',')
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn is_han(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}')
}

/// A capture label token can match visible text when it is at least three
/// characters, or when it is a two-character Han word. Two-character Latin
/// tokens stay below that bar. A longer Han string is one token; it is not
/// split into words.
fn significant_label_token(token: &str) -> bool {
    if matches!(
        token,
        "the"
            | "and"
            | "for"
            | "with"
            | "that"
            | "this"
            | "from"
            | "choosing"
            | "choose"
            | "editor"
    ) {
        return false;
    }
    let count = token.chars().count();
    count >= 3 || (count >= 2 && token.chars().any(is_han))
}

fn significant_object_tokens(object: &ArtifactObject) -> BTreeSet<String> {
    tokens(&object_text(object))
        .into_iter()
        .filter(|token| significant_label_token(token))
        .collect()
}

fn control_kind_matches(kind: &str, object_tokens: &BTreeSet<String>) -> bool {
    match kind {
        "select" => object_tokens
            .iter()
            .any(|token| matches!(token.as_str(), "select" | "selector" | "dropdown")),
        "button" => object_tokens.contains("button"),
        "input" | "textarea" => object_tokens
            .iter()
            .any(|token| matches!(token.as_str(), "input" | "textarea" | "field" | "textbox")),
        _ => false,
    }
}

fn structural_score(object: &ArtifactObject, source: &SourceSymbol) -> (f32, Vec<String>) {
    let object_tokens = significant_object_tokens(object);
    let mut score = 0.0f32;
    let mut fields = Vec::new();

    if let Some(visible_text) = source.visible_text.as_deref() {
        let visible = comma_values(Some(visible_text));
        let matches = object_tokens.intersection(&visible).count() as f32;
        if matches > 0.0 {
            score += (0.04 * matches).min(0.12);
            fields.push("structure:visibleText".to_string());
        }
    }

    let controls = comma_values(source.controls.as_deref());
    let events = comma_values(source.events.as_deref());
    let mut best_control: Option<(f32, f32)> = None;
    for control in &controls {
        let mut parts = control.splitn(2, ':');
        let kind = parts.next().unwrap_or("");
        let name = parts.next();
        let mut ownership = 0.0f32;
        if control_kind_matches(kind, &object_tokens) {
            ownership += 0.08;
        }
        if let Some(name) = name {
            if tokens(name)
                .iter()
                .any(|token| object_tokens.contains(token))
            {
                ownership += 0.04;
            }
        }
        if ownership == 0.0 {
            continue;
        }
        let mut expected_events = BTreeSet::new();
        match kind {
            "select" => {
                expected_events.insert("change");
            }
            "button" => {
                expected_events.insert("click");
            }
            "input" | "textarea" => {
                expected_events.insert("input");
                expected_events.insert("change");
            }
            _ => {}
        }
        let mut event_score = 0.0f32;
        for expected in expected_events {
            if events.contains(expected) {
                event_score += 0.06;
            }
            if let Some(control_name) = name {
                if events.contains(&format!("{expected}:{control_name}")) {
                    event_score += 0.02;
                }
            }
        }
        event_score = event_score.min(0.08);
        let total = ownership + event_score;
        if best_control
            .as_ref()
            .is_none_or(|(best_ownership, best_event)| total > best_ownership + best_event)
        {
            best_control = Some((ownership, event_score));
        }
    }
    let control_score = best_control
        .as_ref()
        .map(|(ownership, _)| *ownership)
        .unwrap_or(0.0);
    if control_score > 0.0 {
        score += control_score;
        fields.push("structure:controlOwnership".to_string());
    }
    let event_score = best_control
        .as_ref()
        .map(|(_, event_score)| *event_score)
        .unwrap_or(0.0);
    if event_score > 0.0 {
        score += event_score;
        fields.push("structure:eventOwnership".to_string());
    }

    if let Some(serialization) = source.serialization.as_deref() {
        let serialization = comma_values(Some(serialization));
        let matches = object_tokens.intersection(&serialization).count() as f32;
        if matches > 0.0 {
            score += (0.03 * matches).min(0.06);
            fields.push("structure:serialization".to_string());
        }
    }

    let has_ui_ownership = control_score > 0.0;
    if has_ui_ownership && !source.depended_by.is_empty() {
        score += 0.02;
        fields.push("structure:dependencyDirection".to_string());
    } else if !has_ui_ownership
        && !source.depends_on.is_empty()
        && fields.iter().any(|field| field == "structure:visibleText")
    {
        score -= 0.02;
        fields.push("structure:dependencyDirection".to_string());
    }

    (score, fields)
}

fn hybrid_score(cosine_score: f32, structural: f32, has_structural_facts: bool) -> f32 {
    if !has_structural_facts {
        return cosine_score.clamp(-1.0, 1.0);
    }
    if cosine_score <= 0.0 {
        return cosine_score.clamp(-1.0, 1.0);
    }
    (cosine_score + structural * cosine_score.powf(0.25) * (1.0 - cosine_score)).clamp(-1.0, 1.0)
}

fn has_structural_facts(source: &SourceSymbol) -> bool {
    source.visible_text.is_some()
        || source.controls.is_some()
        || source.events.is_some()
        || source.serialization.is_some()
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let dot: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let an = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let bn = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    if an == 0.0 || bn == 0.0 {
        0.0
    } else {
        (dot / (an * bn)).clamp(-1.0, 1.0)
    }
}

/// Rank every object/source pairing with the supplied local embedder. The
/// model only orders candidates; matched_fields remain deterministic explanations.
pub fn rank_candidates(
    embedder: &mut impl Embedder,
    artifacts: &[ArtifactObject],
    sources: &[SourceSymbol],
    top: usize,
) -> Result<Vec<RankedCandidate>, String> {
    if artifacts.is_empty() || sources.is_empty() || top == 0 {
        return Ok(Vec::new());
    }
    let mut texts = Vec::new();
    texts.extend(artifacts.iter().map(object_text));
    texts.extend(sources.iter().map(source_text));
    let embeddings = embedder.embed(&texts)?;
    if embeddings.len() != texts.len() {
        return Err("embedder returned a different number of vectors than inputs".into());
    }
    let (object_vectors, source_vectors) = embeddings.split_at(artifacts.len());
    let scores: Vec<Vec<f32>> = object_vectors
        .iter()
        .map(|object_vector| {
            source_vectors
                .iter()
                .map(|source_vector| cosine(object_vector, source_vector))
                .collect()
        })
        .collect();
    let final_scores: Vec<Vec<f32>> = artifacts
        .iter()
        .enumerate()
        .map(|(object_index, object)| {
            sources
                .iter()
                .enumerate()
                .map(|(source_index, source)| {
                    let (structural, _) = structural_score(object, source);
                    hybrid_score(
                        scores[object_index][source_index],
                        structural,
                        has_structural_facts(source),
                    )
                })
                .collect()
        })
        .collect();

    // A destination node may carry several code links (for example across
    // revisions). Rank destination nodes, not individual links, while keeping
    // the best-scoring link as the provenance-bearing representative.
    let mut best_by_object: Vec<std::collections::BTreeMap<String, (f32, usize)>> = Vec::new();
    let mut close_links_by_object: Vec<std::collections::BTreeMap<String, bool>> = Vec::new();
    for object_scores in final_scores.iter() {
        let mut best = std::collections::BTreeMap::new();
        for (source_index, source) in sources.iter().enumerate() {
            let score = object_scores[source_index];
            best.entry(source.node_id.clone())
                .and_modify(|existing: &mut (f32, usize)| {
                    if score > existing.0 || (score == existing.0 && source_index < existing.1) {
                        *existing = (score, source_index);
                    }
                })
                .or_insert((score, source_index));
        }
        let close_links: std::collections::BTreeMap<String, bool> = best
            .iter()
            .map(|(node_id, (best_score, best_index))| {
                let close = sources.iter().enumerate().any(|(source_index, source)| {
                    source.node_id == *node_id
                        && source_index != *best_index
                        && object_scores[source_index] >= MIN_CANDIDATE_SCORE
                        && best_score - object_scores[source_index] <= AMBIGUITY_MARGIN
                });
                (node_id.clone(), close)
            })
            .collect();
        close_links_by_object.push(close_links);
        best_by_object.push(best);
    }

    let mut ranked = Vec::new();
    for (object_index, object) in artifacts.iter().enumerate() {
        let mut pairs: Vec<(f32, usize)> = best_by_object[object_index]
            .iter()
            .map(|(_, (score, source_index))| (*score, *source_index))
            .collect();
        pairs.sort_by(|(score_a, index_a), (score_b, index_b)| {
            score_b
                .total_cmp(score_a)
                .then_with(|| sources[*index_a].node_id.cmp(&sources[*index_b].node_id))
        });
        let object_close_links = &close_links_by_object[object_index];
        let close_alternative = pairs.get(1).is_some_and(|(second_score, _)| {
            let best = pairs[0].0;
            *second_score >= MIN_CANDIDATE_SCORE && best - *second_score <= AMBIGUITY_MARGIN
        });
        for (score, source_index) in pairs.iter().take(top) {
            let source = &sources[*source_index];
            ranked.push(RankedCandidate {
                object_id: object.node_id.clone(),
                source_node_id: source.node_id.clone(),
                path: source.path.clone(),
                symbol: source.symbol.clone(),
                revision: source.revision.clone(),
                score: *score,
                matched_fields: {
                    let mut fields = matched_fields(object, source);
                    let (_, structural_fields) = structural_score(object, source);
                    fields.extend(structural_fields);
                    fields.sort();
                    fields.dedup();
                    fields
                },
                competing_elsewhere: best_by_object.iter().enumerate().any(
                    |(other_object, other_scores)| {
                        other_object != object_index
                            && other_scores
                                .get(&source.node_id)
                                .is_some_and(|(other_score, _)| other_score >= score)
                    },
                ),
                close_alternative: object_close_links
                    .get(&source.node_id)
                    .copied()
                    .unwrap_or(false)
                    || close_alternative,
            });
        }
    }
    Ok(ranked)
}

pub const CANDIDATE_MODEL: &str = "AllMiniLML6V2Q";
pub const CANDIDATE_MODEL_REVISION: &str = "751bff37182d3f1213fa05d7196b954e230abad9";
pub const CANDIDATE_EXTRACTOR_VERSION: &str = "7.8.0";
pub const CANDIDATE_RANKER: &str = "structural-hybrid";
pub const CANDIDATE_RANKER_VERSION: &str = "4";

pub fn candidate_model_cache_root(explicit: Option<&str>) -> std::path::PathBuf {
    explicit.map(std::path::PathBuf::from).unwrap_or_else(|| {
        crate::findings::store_root()
            .join("models")
            .join("fastembed")
    })
}

pub struct FastEmbedder {
    model: fastembed::TextEmbedding,
    pub model_revision: String,
}

const REQUIRED_MODEL_FILES: [&str; 5] = [
    "onnx/model_quantized.onnx",
    "tokenizer.json",
    "config.json",
    "special_tokens_map.json",
    "tokenizer_config.json",
];

pub fn download_candidate_model(cache_dir: &std::path::Path) -> Result<String, String> {
    let cache = hf_hub::Cache::new(cache_dir.to_path_buf());
    let mut builder = hf_hub::api::sync::ApiBuilder::from_cache(cache).with_progress(false);
    if let Ok(endpoint) = std::env::var("HF_ENDPOINT") {
        builder = builder.with_endpoint(endpoint);
    }
    let api = builder.build().map_err(|error| error.to_string())?;
    let repo = api.repo(hf_hub::Repo::with_revision(
        "Xenova/all-MiniLM-L6-v2".to_string(),
        hf_hub::RepoType::Model,
        CANDIDATE_MODEL_REVISION.to_string(),
    ));
    let download_files = || {
        for file in REQUIRED_MODEL_FILES {
            repo.get(file)
                .map_err(|error| format!("could not cache {file}: {error}"))?;
        }
        Ok::<(), String>(())
    };
    download_files()?;
    // Opening the cached files once is part of the explicit cache check. A
    // corrupt cache hit is not repairable through hf-hub's existence check,
    // so remove only the pinned revision's snapshot and referenced blobs once.
    match fastembedder(cache_dir) {
        Ok(embedder) => Ok(embedder.model_revision),
        Err(first_error) => {
            remove_pinned_candidate_cache(cache_dir)?;
            download_files()?;
            fastembedder(cache_dir)
                .map(|embedder| embedder.model_revision)
                .map_err(|second_error| format!("cached model remained unusable after repair (first: {first_error}; second: {second_error})"))
        }
    }
}

fn remove_pinned_candidate_cache(cache_dir: &std::path::Path) -> Result<(), String> {
    let repo = cache_dir.join("models--Xenova--all-MiniLM-L6-v2");
    let snapshot = repo.join("snapshots").join(CANDIDATE_MODEL_REVISION);
    let blobs = repo.join("blobs");
    let canonical_blobs = std::fs::canonicalize(&blobs).unwrap_or_else(|_| blobs.clone());
    for file in REQUIRED_MODEL_FILES {
        let link = snapshot.join(file);
        let is_symlink = std::fs::symlink_metadata(&link)
            .map(|metadata| metadata.file_type().is_symlink())
            .unwrap_or(false);
        if !is_symlink {
            continue;
        }
        if let Ok(target) = std::fs::canonicalize(&link) {
            if target.starts_with(&canonical_blobs) {
                match std::fs::remove_file(&target) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => {
                        return Err(format!(
                            "could not remove corrupt cached model blob {}: {error}",
                            target.display()
                        ))
                    }
                }
            }
        }
    }
    if snapshot.exists() {
        std::fs::remove_dir_all(&snapshot)
            .map_err(|error| format!("could not remove corrupt pinned model snapshot: {error}"))?;
    }
    let revision_ref = repo.join("refs").join(CANDIDATE_MODEL_REVISION);
    if revision_ref.exists() {
        std::fs::remove_file(&revision_ref).map_err(|error| {
            format!("could not remove corrupt pinned model revision ref: {error}")
        })?;
    }
    Ok(())
}

fn cached_model_snapshot(cache_dir: &std::path::Path) -> Result<std::path::PathBuf, String> {
    let repo = cache_dir.join("models--Xenova--all-MiniLM-L6-v2");
    let snapshot = repo.join("snapshots").join(CANDIDATE_MODEL_REVISION);
    if REQUIRED_MODEL_FILES
        .iter()
        .all(|file| snapshot.join(file).is_file())
    {
        Ok(snapshot)
    } else {
        Err("candidate model cache is incomplete".into())
    }
}

pub fn fastembedder(cache_dir: &std::path::Path) -> Result<FastEmbedder, String> {
    let snapshot = cached_model_snapshot(cache_dir)?;
    let read = |file: &str| {
        std::fs::read(snapshot.join(file))
            .map_err(|error| format!("could not read cached {file}: {error}"))
    };
    let tokenizer_files = fastembed::TokenizerFiles {
        tokenizer_file: read("tokenizer.json")?,
        config_file: read("config.json")?,
        special_tokens_map_file: read("special_tokens_map.json")?,
        tokenizer_config_file: read("tokenizer_config.json")?,
    };
    let model_files = fastembed::UserDefinedEmbeddingModel::new(
        read("onnx/model_quantized.onnx")?,
        tokenizer_files,
    )
    .with_pooling(fastembed::Pooling::Mean)
    .with_quantization(fastembed::QuantizationMode::Dynamic);
    let model = fastembed::TextEmbedding::try_new_from_user_defined(
        model_files,
        fastembed::InitOptionsUserDefined::new(),
    )
    .map_err(|error| error.to_string())?;
    let model_revision = snapshot
        .file_name()
        .and_then(|revision| revision.to_str())
        .unwrap_or("unknown")
        .to_string();
    Ok(FastEmbedder {
        model,
        model_revision,
    })
}

impl Embedder for FastEmbedder {
    fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        self.model
            .embed(texts, None)
            .map_err(|error| error.to_string())
    }
}

pub const MIN_CANDIDATE_SCORE: f32 = 0.35;
pub const AMBIGUITY_MARGIN: f32 = 0.03;

fn note(text: &str) -> Value {
    Value::String(text.chars().take(500).collect())
}

/// Merge scan structure into an artifact draft and append top-N model-ranked
/// mapping candidates. The command output is a draft bundle; nothing here
/// confirms or rewrites the input artifact.
pub fn apply_candidate_edges(
    artifact_bundle: &mut Value,
    artifact_snapshot: &str,
    scan_bundle: &Value,
    scan_snapshot: &str,
    ranked: &[RankedCandidate],
    provenance: &Value,
) -> Result<(), String> {
    let scan_version = version(scan_bundle, scan_snapshot)?;
    let scan_nodes = scan_version["nodes"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let scan_edges = scan_version["edges"]
        .as_array()
        .cloned()
        .unwrap_or_default();

    let versions = artifact_bundle["versions"]
        .as_array_mut()
        .ok_or("artifact versions must be an array")?;
    let artifact_version = versions
        .iter_mut()
        .find(|version| version["id"].as_str() == Some(artifact_snapshot))
        .ok_or_else(|| format!("no snapshot {artifact_snapshot} in artifact bundle"))?;
    let nodes = artifact_version["nodes"]
        .as_array_mut()
        .ok_or("artifact snapshot nodes must be an array")?;
    let mut existing_nodes: std::collections::BTreeMap<String, Value> = nodes
        .iter()
        .filter_map(|node| node["id"].as_str().map(|id| (id.to_string(), node.clone())))
        .collect();
    for node in scan_nodes {
        if let Some(id) = node["id"].as_str() {
            if let Some(existing) = existing_nodes.get(id) {
                if *existing != node {
                    let mut existing_without_scan = existing.clone();
                    let mut node_without_scan = node.clone();
                    existing_without_scan
                        .as_object_mut()
                        .map(|object| object.remove("pluginData"));
                    node_without_scan
                        .as_object_mut()
                        .map(|object| object.remove("pluginData"));
                    if existing_without_scan != node_without_scan {
                        return Err(format!(
                            "scan node {id} conflicts with an existing artifact node"
                        ));
                    }
                    let Some(existing_node) = nodes
                        .iter_mut()
                        .find(|existing_node| existing_node["id"].as_str() == Some(id))
                    else {
                        return Err(format!(
                            "scan node {id} changed while merging scan metadata"
                        ));
                    };
                    let object = existing_node
                        .as_object_mut()
                        .ok_or_else(|| format!("scan node {id} must be an object"))?;
                    let mut merged = serde_json::Map::new();
                    if let Some(existing_data) = object.get("pluginData").and_then(Value::as_object)
                    {
                        for (key, value) in existing_data {
                            if !key.starts_with("scan.") {
                                merged.insert(key.clone(), value.clone());
                            }
                        }
                    }
                    let scan_entries = node["pluginData"]
                        .as_object()
                        .map(|scan_data| {
                            scan_data
                                .iter()
                                .filter(|(key, _)| key.starts_with("scan."))
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    if merged.len() + scan_entries.len() <= 50 {
                        for (key, value) in scan_entries {
                            merged.insert(key.clone(), value.clone());
                        }
                    }
                    if merged.is_empty() {
                        object.remove("pluginData");
                    } else {
                        object.insert("pluginData".into(), Value::Object(merged));
                    }
                    existing_nodes.insert(id.to_string(), existing_node.clone());
                }
            } else {
                existing_nodes.insert(id.to_string(), node.clone());
                nodes.push(node);
            }
        }
    }
    let edges = artifact_version["edges"]
        .as_array_mut()
        .ok_or("artifact snapshot edges must be an array")?;
    let refresh_objects: BTreeSet<&str> = ranked
        .iter()
        .map(|candidate| candidate.object_id.as_str())
        .collect();
    edges.retain(|edge| {
        if edge.get("mappingCandidate").is_none() || edge["type"].as_str() != Some("calls") {
            return true;
        }
        if !edge["from"]
            .as_str()
            .is_some_and(|id| refresh_objects.contains(id))
        {
            return true;
        }
        edge["confirmation"]["state"].as_str() == Some("confirmed")
    });
    let edge_key = |edge: &Value| {
        format!(
            "{}\u{1f}{}\u{1f}{}",
            edge["from"].as_str().unwrap_or(""),
            edge["to"].as_str().unwrap_or(""),
            edge["type"].as_str().unwrap_or("")
        )
    };
    let mut existing_edges: BTreeSet<String> = edges.iter().map(edge_key).collect();
    for mut edge in scan_edges {
        if let Some(object) = edge.as_object_mut() {
            let warning = matches!(
                object
                    .get("confirmation")
                    .and_then(|confirmation| confirmation["state"].as_str()),
                Some("unresolved" | "stale")
            );
            if warning {
                if let Some(confirmation) = object
                    .get_mut("confirmation")
                    .and_then(Value::as_object_mut)
                {
                    confirmation.remove("sinceVersion");
                }
            } else {
                object.remove("confirmation");
            }
            object.insert("inferred".into(), true.into());
        }
        if existing_edges.insert(edge_key(&edge)) {
            edges.push(edge);
        }
    }

    let mut by_object: std::collections::BTreeMap<&str, Vec<&RankedCandidate>> =
        std::collections::BTreeMap::new();
    for candidate in ranked {
        by_object
            .entry(candidate.object_id.as_str())
            .or_default()
            .push(candidate);
    }
    for candidates in by_object.values_mut() {
        candidates.sort_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| a.source_node_id.cmp(&b.source_node_id))
        });
        let close_alternative = candidates
            .first()
            .is_some_and(|candidate| candidate.close_alternative)
            || candidates.get(1).is_some_and(|candidate| {
                let best = candidates[0].score;
                candidate.score >= MIN_CANDIDATE_SCORE && best - candidate.score <= AMBIGUITY_MARGIN
            });
        for (index, candidate) in candidates.iter().enumerate() {
            let key = format!(
                "{}\u{1f}{}\u{1f}calls",
                candidate.object_id, candidate.source_node_id
            );
            if existing_edges.contains(&key) {
                continue;
            }
            let mut metadata = provenance.clone();
            metadata["score"] = serde_json::json!(candidate.score);
            metadata["path"] = serde_json::json!(candidate.path);
            metadata["symbol"] = serde_json::json!(candidate.symbol);
            metadata["matchedFields"] = serde_json::json!(candidate.matched_fields);
            let mut edge = serde_json::json!({
                "from": candidate.object_id,
                "to": candidate.source_node_id,
                "type": "calls",
                "inferred": true,
                "mappingCandidate": metadata,
            });
            let revision_matches = candidate.revision.as_deref() == Some(scan_snapshot);
            let (state, reason) = if !revision_matches {
                (
                    Some("stale"),
                    format!(
                        "source revision {} does not match scan snapshot {scan_snapshot}",
                        candidate.revision.as_deref().unwrap_or("missing")
                    ),
                )
            } else if candidate.competing_elsewhere {
                (
                    Some("unresolved"),
                    "source matches another visible object at least as strongly".to_string(),
                )
            } else if candidate.score < MIN_CANDIDATE_SCORE {
                (
                    Some("unresolved"),
                    format!(
                        "candidate score {:.3} is below threshold {:.3}",
                        candidate.score, MIN_CANDIDATE_SCORE
                    ),
                )
            } else if close_alternative {
                (
                    Some("unresolved"),
                    "multiple close candidates require reviewer resolution".to_string(),
                )
            } else if index > 0 {
                (
                    Some("unresolved"),
                    "lower-ranked alternative requires reviewer resolution".to_string(),
                )
            } else {
                (None, String::new())
            };
            if let Some(state) = state {
                edge["confirmation"] = serde_json::json!({"state": state, "note": note(&reason)});
            }
            edges.push(edge);
            existing_edges.insert(key);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct ScriptEmbedder;
    impl Embedder for ScriptEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("alpha") {
                        vec![1.0, 0.0]
                    } else if text.contains("beta") {
                        vec![0.0, 1.0]
                    } else {
                        vec![0.5, 0.5]
                    }
                })
                .collect())
        }
    }

    fn artifact_bundle() -> Value {
        json!({"versions":[{"id":"capture","nodes":[
            {"id":"target:draft","kind":"target","label":"Review","contextLabel":"Queue draft","description":"Draft row action"},
            {"id":"target:ready","kind":"target","label":"Review","contextLabel":"Open ready order","description":"Ready row action"},
            {"id":"service:unrelated","kind":"service","label":"Unrelated"}
        ],"capture":{"pngBase64":"iVBORw0KGgo=","width":100,"height":100,"hotspots":[
            {"nodeId":"target:draft","x":0,"y":0,"width":10,"height":10},
            {"nodeId":"target:ready","x":0,"y":20,"width":10,"height":10}
        ]},"edges":[]}]})
    }

    #[test]
    fn extraction_uses_hotspot_text_and_source_code_links() {
        let artifacts = artifact_objects(&artifact_bundle(), "capture").unwrap();
        assert_eq!(artifacts.len(), 2);
        assert_eq!(artifacts[0].context_label.as_deref(), Some("Queue draft"));
        let scan = json!({"versions":[{"id":"scan","nodes":[{"id":"module:src/reviewDraft.ts","label":"reviewDraft","kind":"service","codeLinks":[{"path":"src/reviewDraft.ts","symbol":"reviewDraft","language":"typescript","revision":"scan"}]}],"edges":[]}]});
        let sources = source_symbols(&scan, "scan").unwrap();
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].path, "src/reviewDraft.ts");
        assert_eq!(sources[0].revision.as_deref(), Some("scan"));
    }

    #[test]
    fn digest_is_order_independent_but_input_sensitive() {
        let artifacts = artifact_objects(&artifact_bundle(), "capture").unwrap();
        let scan = json!({"versions":[{"id":"scan","nodes":[{"id":"module:a","label":"a","kind":"service","codeLinks":[{"path":"a.ts","symbol":"alpha","revision":"scan"}]},{"id":"module:b","label":"b","kind":"service","codeLinks":[{"path":"b.ts","symbol":"beta","revision":"scan"}]}],"edges":[]}]});
        let ordered = source_symbols(&scan, "scan").unwrap();
        let mut reversed = ordered.clone();
        reversed.reverse();
        assert_eq!(
            canonical_input_digest(&artifacts, &ordered),
            canonical_input_digest(&artifacts, &reversed)
        );
        let mut changed = reversed.clone();
        changed[0].symbol = "gamma".into();
        assert_ne!(
            canonical_input_digest(&artifacts, &reversed),
            canonical_input_digest(&artifacts, &changed)
        );
    }

    struct CompetitionEmbedder;
    impl Embedder for CompetitionEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("alpha object") {
                        vec![1.0, 0.0]
                    } else if text.contains("beta object") || text.contains("beta dominant") {
                        vec![0.0, 1.0]
                    } else {
                        vec![0.6, 0.8]
                    }
                })
                .collect())
        }
    }

    #[test]
    fn competition_uses_all_pairs_even_when_preferred_object_is_truncated() {
        let artifacts = vec![
            ArtifactObject {
                node_id: "a".into(),
                label: "alpha object".into(),
                context_label: None,
                description: None,
            },
            ArtifactObject {
                node_id: "b".into(),
                label: "beta object".into(),
                context_label: None,
                description: None,
            },
        ];
        let sources = vec![
            SourceSymbol {
                node_id: "shared".into(),
                label: "shared".into(),
                context_label: None,
                description: None,
                path: "shared.ts".into(),
                symbol: "shared".into(),
                language: None,
                revision: None,
                ..Default::default()
            },
            SourceSymbol {
                node_id: "dominant".into(),
                label: "beta dominant".into(),
                context_label: None,
                description: None,
                path: "dominant.ts".into(),
                symbol: "dominant".into(),
                language: None,
                revision: None,
                ..Default::default()
            },
        ];
        let ranked = rank_candidates(&mut CompetitionEmbedder, &artifacts, &sources, 1).unwrap();
        let alpha_shared = ranked
            .iter()
            .find(|candidate| candidate.object_id == "a" && candidate.source_node_id == "shared")
            .unwrap();
        assert!(alpha_shared.competing_elsewhere);
    }

    struct StructuralEmbedder;
    impl Embedder for StructuralEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("Original runtime reference") {
                        vec![1.0, 0.0]
                    } else if text.contains("assembly") {
                        vec![0.45, 0.893]
                    } else if text.contains("finding") {
                        vec![0.35, 0.937]
                    } else {
                        vec![0.0, 1.0]
                    }
                })
                .collect())
        }
    }

    fn structural_scan_bundle() -> Value {
        json!({"versions":[{"id":"scan","nodes":[
            {"id":"module:views/finding.ts","kind":"service","label":"finding","codeLinks":[{"path":"views/finding.ts","symbol":"finding","revision":"scan"}],"pluginData":{
                "scan.extractor":"typescript-static-v1",
                "scan.visibletext":"original,runtime,reference,receipt,run",
                "scan.controls":"select:run",
                "scan.events":"change,change:run",
                "scan.serialization":"finding,receipt,json"
            }},
            {"id":"module:views/assembly.ts","kind":"service","label":"assembly","codeLinks":[{"path":"views/assembly.ts","symbol":"assembly","revision":"scan"}],"pluginData":{
                "scan.extractor":"typescript-static-v1",
                "scan.visibletext":"runtime,run,reset",
                "scan.events":"click"
            }}
        ],"edges":[{"from":"module:views/assembly.ts","to":"module:views/finding.ts","type":"dependsOn","inferred":true}]}]})
    }

    struct TieredEmbedder;
    impl Embedder for TieredEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("alpha selector") {
                        vec![1.0, 0.0]
                    } else if text.contains("high") {
                        vec![0.98, 0.199]
                    } else if text.contains("middle") {
                        vec![0.9, 0.4359]
                    } else {
                        vec![-1.0, 0.0]
                    }
                })
                .collect())
        }
    }

    struct EqualAlphaEmbedder;
    impl Embedder for EqualAlphaEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("alpha selector") {
                        vec![1.0, 0.0]
                    } else {
                        vec![0.5, 0.8660254]
                    }
                })
                .collect())
        }
    }

    #[test]
    fn mixed_scans_use_one_score_scale_so_factless_modules_do_not_bury_ui_owners() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:alpha".into(),
            label: "alpha selector".into(),
            context_label: None,
            description: Some("select alpha".into()),
        }];
        let source = |node: &str, visible: Option<&str>| SourceSymbol {
            node_id: node.into(),
            label: node.into(),
            context_label: None,
            description: None,
            path: format!("{node}.ts"),
            symbol: node.into(),
            language: None,
            revision: Some("scan".into()),
            visible_text: visible.map(str::to_string),
            controls: visible.map(|_| "select:alpha".to_string()),
            events: visible.map(|_| "change,change:alpha".to_string()),
            ..Default::default()
        };
        let sources = vec![source("owner", Some("alpha")), source("factless", None)];
        let ranked = rank_candidates(&mut EqualAlphaEmbedder, &artifacts, &sources, 2).unwrap();
        let owner = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "owner")
            .unwrap();
        let factless = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "factless")
            .unwrap();
        assert!(
            owner.score > factless.score,
            "owner {owner:?} factless {factless:?}"
        );
    }

    #[test]
    fn two_character_han_label_matches_visible_text_and_a_short_latin_label_does_not() {
        let save = ArtifactObject {
            node_id: "target:save".into(),
            label: "保存".into(),
            context_label: None,
            description: None,
        };
        let owner = SourceSymbol {
            node_id: "module:save.tsx".into(),
            label: "save".into(),
            path: "save.tsx".into(),
            symbol: "Save".into(),
            visible_text: Some("保存,取消".into()),
            ..Default::default()
        };
        let other = SourceSymbol {
            node_id: "module:other.tsx".into(),
            label: "other".into(),
            path: "other.tsx".into(),
            symbol: "Other".into(),
            visible_text: Some("取消".into()),
            ..Default::default()
        };
        let (score, fields) = structural_score(&save, &owner);
        assert!(
            fields.iter().any(|field| field == "structure:visibleText"),
            "{fields:?}"
        );
        assert!(score > 0.0, "{score}");
        let (_, other_fields) = structural_score(&save, &other);
        assert!(
            !other_fields
                .iter()
                .any(|field| field == "structure:visibleText"),
            "{other_fields:?}"
        );

        let latin = ArtifactObject {
            node_id: "target:ok".into(),
            label: "ok".into(),
            context_label: None,
            description: None,
        };
        let latin_source = SourceSymbol {
            node_id: "module:ok.ts".into(),
            label: "ok".into(),
            path: "ok.ts".into(),
            symbol: "ok".into(),
            visible_text: Some("ok".into()),
            ..Default::default()
        };
        let (_, latin_fields) = structural_score(&latin, &latin_source);
        assert!(
            !latin_fields
                .iter()
                .any(|field| field == "structure:visibleText"),
            "{latin_fields:?}"
        );
    }

    #[test]
    fn structure_alone_stays_below_the_candidate_threshold_without_embedding_support() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:alpha".into(),
            label: "alpha selector".into(),
            context_label: None,
            description: Some("select alpha".into()),
        }];
        let source = SourceSymbol {
            node_id: "module:a".into(),
            label: "alpha".into(),
            context_label: None,
            description: None,
            path: "a.ts".into(),
            symbol: "alpha".into(),
            language: None,
            revision: Some("scan".into()),
            visible_text: Some("alpha,selector,select".into()),
            controls: Some("select:alpha".into()),
            events: Some("change,change:alpha".into()),
            serialization: Some("alpha,select".into()),
            ..Default::default()
        };
        let ranked = rank_candidates(&mut TieredEmbedder, &artifacts, &[source], 1).unwrap();
        assert!(
            ranked[0].score < MIN_CANDIDATE_SCORE,
            "structure alone should not clear the candidate threshold: {ranked:?}"
        );
    }

    #[test]
    fn high_embedding_scores_do_not_collapse_into_artificial_hybrid_ties() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:alpha".into(),
            label: "alpha selector".into(),
            context_label: None,
            description: Some("select alpha".into()),
        }];
        let source = |node: &str| SourceSymbol {
            node_id: node.into(),
            label: node.into(),
            context_label: None,
            description: None,
            path: format!("{node}.ts"),
            symbol: node.into(),
            language: None,
            revision: Some("scan".into()),
            visible_text: Some("alpha,selector,select".into()),
            ..Default::default()
        };
        let sources = vec![source("high"), source("middle")];
        let ranked = rank_candidates(&mut TieredEmbedder, &artifacts, &sources, 2).unwrap();
        let high = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "high")
            .unwrap();
        let middle = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "middle")
            .unwrap();
        assert!(high.score > middle.score, "high {high:?} middle {middle:?}");
    }

    #[test]
    fn structural_owner_outranks_vocabulary_sharing_caller() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:original-runtime-reference".into(),
            label: "Original runtime reference".into(),
            context_label: Some("finding editor".into()),
            description: Some("selector for choosing a frozen receipt or current run".into()),
        }];
        let scan = structural_scan_bundle();
        let sources = source_symbols(&scan, "scan").unwrap();
        let ranked = rank_candidates(&mut StructuralEmbedder, &artifacts, &sources, 2).unwrap();
        assert_eq!(ranked[0].source_node_id, "module:views/finding.ts");
        assert!(
            ranked[0].score > ranked[1].score,
            "owner {:?} caller {:?}",
            ranked[0],
            ranked[1]
        );
        assert!(ranked[0]
            .matched_fields
            .iter()
            .any(|field| field == "structure:visibleText"));
        assert!(ranked[0]
            .matched_fields
            .iter()
            .any(|field| field == "structure:controlOwnership"));
        assert!(ranked[0]
            .matched_fields
            .iter()
            .any(|field| field == "structure:eventOwnership"));
        assert!(ranked[0]
            .matched_fields
            .iter()
            .any(|field| field == "structure:serialization"));
    }

    struct HalfEmbedder;
    impl Embedder for HalfEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("Run selector") {
                        vec![1.0, 0.0]
                    } else {
                        vec![0.5, 0.8660254]
                    }
                })
                .collect())
        }
    }

    #[test]
    fn camel_case_control_names_still_contribute_name_ownership() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:run".into(),
            label: "Run selector".into(),
            context_label: None,
            description: Some("select the current run".into()),
        }];
        let source = |node: &str, controls: Option<&str>, events: Option<&str>| SourceSymbol {
            node_id: node.into(),
            label: node.into(),
            context_label: None,
            description: None,
            path: format!("{node}.ts"),
            symbol: node.into(),
            language: None,
            revision: Some("scan".into()),
            controls: controls.map(str::to_string),
            events: events.map(str::to_string),
            ..Default::default()
        };
        let sources = vec![
            source("named", Some("select:runId"), Some("change,change:runId")),
            source("plain", Some("select"), Some("change")),
        ];
        let ranked = rank_candidates(&mut HalfEmbedder, &artifacts, &sources, 2).unwrap();
        let named = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "named")
            .unwrap();
        let plain = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "plain")
            .unwrap();
        assert!(named.score > plain.score, "named {named:?} plain {plain:?}");
    }

    #[test]
    fn control_ownership_does_not_combine_kind_and_name_from_unrelated_controls() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:run".into(),
            label: "Run selector".into(),
            context_label: None,
            description: Some("select the current run".into()),
        }];
        let source = |node: &str, controls: &str, events: &str| SourceSymbol {
            node_id: node.into(),
            label: node.into(),
            context_label: None,
            description: None,
            path: format!("{node}.ts"),
            symbol: node.into(),
            language: None,
            revision: Some("scan".into()),
            controls: Some(controls.into()),
            events: Some(events.into()),
            ..Default::default()
        };
        let sources = vec![
            source("owner", "select:run", "change,change:run"),
            source("split", "select:country,input:run", "change,change:run"),
        ];
        let ranked = rank_candidates(&mut HalfEmbedder, &artifacts, &sources, 2).unwrap();
        let owner = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "owner")
            .unwrap();
        let split = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "split")
            .unwrap();
        assert!(owner.score > split.score, "owner {owner:?} split {split:?}");
    }

    #[test]
    fn camel_case_named_handlers_receive_their_named_event_bonus() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:run".into(),
            label: "Run selector".into(),
            context_label: None,
            description: Some("select the current run".into()),
        }];
        let source = |node: &str, events: &str| SourceSymbol {
            node_id: node.into(),
            label: node.into(),
            context_label: None,
            description: None,
            path: format!("{node}.ts"),
            symbol: node.into(),
            language: None,
            revision: Some("scan".into()),
            controls: Some("select:runId".into()),
            events: Some(events.into()),
            ..Default::default()
        };
        let sources = vec![
            source("named", "change,change:runId"),
            source("generic", "change"),
        ];
        let ranked = rank_candidates(&mut HalfEmbedder, &artifacts, &sources, 2).unwrap();
        let named = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "named")
            .unwrap();
        let generic = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "generic")
            .unwrap();
        assert!(
            named.score > generic.score,
            "named {named:?} generic {generic:?}"
        );
    }

    #[test]
    fn tied_controls_keep_the_matching_named_handler_credit() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:run".into(),
            label: "Run selector".into(),
            context_label: None,
            description: Some("select the current run".into()),
        }];
        let source = |node: &str, controls: &str| SourceSymbol {
            node_id: node.into(),
            label: node.into(),
            context_label: None,
            description: None,
            path: format!("{node}.ts"),
            symbol: node.into(),
            language: None,
            revision: Some("scan".into()),
            controls: Some(controls.into()),
            events: Some("change,change:runName".into()),
            ..Default::default()
        };
        let sources = vec![
            source("tied", "select:runId,select:runName"),
            source("sole", "select:runName"),
        ];
        let ranked = rank_candidates(&mut HalfEmbedder, &artifacts, &sources, 2).unwrap();
        let tied = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "tied")
            .unwrap();
        let sole = ranked
            .iter()
            .find(|candidate| candidate.source_node_id == "sole")
            .unwrap();
        assert!(
            (tied.score - sole.score).abs() < 0.000001,
            "tied {tied:?} sole {sole:?}"
        );
    }

    #[test]
    fn structural_facts_and_dependency_direction_change_the_input_digest() {
        let artifacts = artifact_objects(&artifact_bundle(), "capture").unwrap();
        let scan = structural_scan_bundle();
        let sources = source_symbols(&scan, "scan").unwrap();
        let mut without_structure = scan.clone();
        for node in without_structure["versions"][0]["nodes"]
            .as_array_mut()
            .unwrap()
        {
            node.as_object_mut().unwrap().remove("pluginData");
        }
        without_structure["versions"][0]["edges"] = json!([]);
        let plain_sources = source_symbols(&without_structure, "scan").unwrap();
        assert_ne!(
            canonical_input_digest(&artifacts, &sources),
            canonical_input_digest(&artifacts, &plain_sources)
        );
    }

    struct NegativeEmbedder;
    impl Embedder for NegativeEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("alpha control") {
                        vec![1.0, 0.0]
                    } else {
                        vec![-1.0, 0.0]
                    }
                })
                .collect())
        }
    }

    #[test]
    fn dependency_edges_alone_do_not_change_plain_embedding_scores() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:alpha".into(),
            label: "alpha control".into(),
            context_label: None,
            description: None,
        }];
        let mut source = SourceSymbol {
            node_id: "module:a".into(),
            label: "alpha".into(),
            context_label: None,
            description: None,
            path: "a.ts".into(),
            symbol: "alpha".into(),
            language: None,
            revision: Some("scan".into()),
            ..Default::default()
        };
        source.depends_on.insert("module:owner".into());
        let ranked = rank_candidates(&mut NegativeEmbedder, &artifacts, &[source], 1).unwrap();
        assert!(
            (ranked[0].score + 1.0).abs() < 0.0001,
            "score changed despite no structural pluginData: {ranked:?}"
        );
    }

    #[test]
    fn scan_nodes_without_structural_facts_keep_plain_embedding_explanations() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:alpha".into(),
            label: "alpha control".into(),
            context_label: None,
            description: None,
        }];
        let sources = vec![SourceSymbol {
            node_id: "module:a".into(),
            label: "alpha".into(),
            context_label: None,
            description: None,
            path: "a.ts".into(),
            symbol: "alpha".into(),
            language: None,
            revision: Some("scan".into()),
            ..Default::default()
        }];
        let ranked = rank_candidates(&mut ScriptEmbedder, &artifacts, &sources, 1).unwrap();
        assert!((ranked[0].score - 1.0).abs() < 0.0001);
        assert!(!ranked[0]
            .matched_fields
            .iter()
            .any(|field| field.starts_with("structure:")));
    }

    #[test]
    fn cached_snapshot_uses_the_pinned_revision() {
        let root = std::env::temp_dir().join(format!("pt-cache-rev-{}", std::process::id()));
        let repo = root.join("models--Xenova--all-MiniLM-L6-v2");
        let old = repo.join("snapshots").join("oldrev");
        let current = repo
            .join("snapshots")
            .join("751bff37182d3f1213fa05d7196b954e230abad9");
        for file in REQUIRED_MODEL_FILES {
            let path = old.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, []).unwrap();
        }
        std::fs::create_dir_all(&current).unwrap();
        assert!(cached_model_snapshot(&root).is_err());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn top_one_still_marks_a_close_runner_up_as_ambiguous() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:alpha".into(),
            label: "alpha control".into(),
            context_label: None,
            description: None,
        }];
        let sources = vec![
            SourceSymbol {
                node_id: "module:a".into(),
                label: "alpha".into(),
                context_label: None,
                description: None,
                path: "a.ts".into(),
                symbol: "alpha".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
            SourceSymbol {
                node_id: "module:a2".into(),
                label: "alpha copy".into(),
                context_label: None,
                description: None,
                path: "a2.ts".into(),
                symbol: "alphaCopy".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
        ];
        let ranked = rank_candidates(&mut ScriptEmbedder, &artifacts, &sources, 1).unwrap();
        assert_eq!(ranked.len(), 1);
        assert!(ranked[0].close_alternative);
    }

    struct TieEmbedder;
    impl Embedder for TieEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
        }
    }

    #[test]
    fn tied_controls_for_one_source_are_competing_even_without_a_winner() {
        let artifacts = vec![
            ArtifactObject {
                node_id: "a".into(),
                label: "same".into(),
                context_label: None,
                description: None,
            },
            ArtifactObject {
                node_id: "b".into(),
                label: "same".into(),
                context_label: None,
                description: None,
            },
        ];
        let sources = vec![SourceSymbol {
            node_id: "shared".into(),
            label: "same".into(),
            context_label: None,
            description: None,
            path: "same.ts".into(),
            symbol: "same".into(),
            language: None,
            revision: None,
            ..Default::default()
        }];
        let ranked = rank_candidates(&mut TieEmbedder, &artifacts, &sources, 1).unwrap();
        assert!(ranked.iter().all(|candidate| candidate.competing_elsewhere));
    }

    struct DistantTieEmbedder;
    impl Embedder for DistantTieEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("winner") || text.contains("object") {
                        vec![1.0, 0.0]
                    } else {
                        vec![0.4, 0.916_515_2]
                    }
                })
                .collect())
        }
    }

    #[test]
    fn close_links_on_a_distant_runner_up_do_not_ambiguate_the_winner() {
        let artifacts = vec![ArtifactObject {
            node_id: "a".into(),
            label: "object".into(),
            context_label: None,
            description: None,
        }];
        let sources = vec![
            SourceSymbol {
                node_id: "winner".into(),
                label: "winner".into(),
                context_label: None,
                description: None,
                path: "winner.ts".into(),
                symbol: "winner".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
            SourceSymbol {
                node_id: "loser".into(),
                label: "distant one".into(),
                context_label: None,
                description: None,
                path: "one.ts".into(),
                symbol: "one".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
            SourceSymbol {
                node_id: "loser".into(),
                label: "distant two".into(),
                context_label: None,
                description: None,
                path: "two.ts".into(),
                symbol: "two".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
        ];
        let ranked = rank_candidates(&mut DistantTieEmbedder, &artifacts, &sources, 1).unwrap();
        assert_eq!(ranked.len(), 1);
        assert_eq!(ranked[0].source_node_id, "winner");
        assert!(!ranked[0].close_alternative);
    }

    struct SameNodeStructuralEmbedder;
    impl Embedder for SameNodeStructuralEmbedder {
        fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            Ok(texts
                .iter()
                .map(|text| {
                    if text.contains("alpha control") {
                        vec![1.0, 0.0]
                    } else {
                        vec![0.8, 0.6]
                    }
                })
                .collect())
        }
    }

    #[test]
    fn structural_scores_do_not_hide_close_links_on_one_destination_node() {
        let artifacts = vec![ArtifactObject {
            node_id: "a".into(),
            label: "alpha control".into(),
            context_label: None,
            description: None,
        }];
        let source = |path: &str| SourceSymbol {
            node_id: "shared".into(),
            label: "same".into(),
            context_label: None,
            description: None,
            path: path.into(),
            symbol: "same".into(),
            language: None,
            revision: Some("scan".into()),
            visible_text: Some("alpha".into()),
            ..Default::default()
        };
        let sources = vec![source("one.ts"), source("two.ts")];
        let ranked =
            rank_candidates(&mut SameNodeStructuralEmbedder, &artifacts, &sources, 1).unwrap();
        assert_eq!(ranked.len(), 1);
        assert!(
            ranked[0].close_alternative,
            "hybrid scoring must compare both links on the same final scale: {ranked:?}"
        );
    }

    #[test]
    fn close_links_on_one_destination_node_are_still_ambiguous() {
        let artifacts = vec![ArtifactObject {
            node_id: "a".into(),
            label: "same".into(),
            context_label: None,
            description: None,
        }];
        let sources = vec![
            SourceSymbol {
                node_id: "shared".into(),
                label: "same".into(),
                context_label: None,
                description: None,
                path: "one.ts".into(),
                symbol: "one".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
            SourceSymbol {
                node_id: "shared".into(),
                label: "same".into(),
                context_label: None,
                description: None,
                path: "two.ts".into(),
                symbol: "two".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
        ];
        let ranked = rank_candidates(&mut TieEmbedder, &artifacts, &sources, 1).unwrap();
        assert_eq!(ranked.len(), 1);
        assert!(ranked[0].close_alternative);
    }

    #[test]
    fn ranking_returns_distinct_destination_nodes_before_using_links() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:alpha".into(),
            label: "alpha control".into(),
            context_label: None,
            description: None,
        }];
        let sources = vec![
            SourceSymbol {
                node_id: "module:multi".into(),
                label: "multi".into(),
                context_label: None,
                description: None,
                path: "a.ts".into(),
                symbol: "alpha".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
            SourceSymbol {
                node_id: "module:multi".into(),
                label: "multi".into(),
                context_label: None,
                description: None,
                path: "b.ts".into(),
                symbol: "beta".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
            SourceSymbol {
                node_id: "module:other".into(),
                label: "other".into(),
                context_label: None,
                description: None,
                path: "c.ts".into(),
                symbol: "beta".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
        ];
        let ranked = rank_candidates(&mut ScriptEmbedder, &artifacts, &sources, 2).unwrap();
        let ids: std::collections::BTreeSet<_> = ranked
            .iter()
            .map(|candidate| candidate.source_node_id.as_str())
            .collect();
        assert_eq!(ids.len(), 2);
    }

    #[test]
    fn candidate_model_cache_root_honors_override_and_workbench_home() {
        assert_eq!(
            candidate_model_cache_root(Some("custom-cache")).to_string_lossy(),
            "custom-cache"
        );
        assert!(candidate_model_cache_root(None).ends_with("models/fastembed"));
    }

    #[test]
    fn cosine_ranking_returns_top_candidates_and_token_match_explanations() {
        let artifacts = vec![ArtifactObject {
            node_id: "target:alpha".into(),
            label: "alpha control".into(),
            context_label: None,
            description: None,
        }];
        let sources = vec![
            SourceSymbol {
                node_id: "module:a".into(),
                label: "alpha".into(),
                context_label: None,
                description: None,
                path: "a.ts".into(),
                symbol: "alpha".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
            SourceSymbol {
                node_id: "module:b".into(),
                label: "beta".into(),
                context_label: None,
                description: None,
                path: "b.ts".into(),
                symbol: "beta".into(),
                language: None,
                revision: Some("scan".into()),
                ..Default::default()
            },
        ];
        let mut embedder = ScriptEmbedder;
        let ranked = rank_candidates(&mut embedder, &artifacts, &sources, 1).unwrap();
        assert_eq!(ranked.len(), 1);
        assert_eq!(ranked[0].source_node_id, "module:a");
        assert!(ranked[0].score > 0.99);
        assert!(ranked[0]
            .matched_fields
            .contains(&"label<->symbol".to_string()));
    }

    fn artifact_value() -> Value {
        json!({"schemaVersion":1,"versions":[{"id":"capture","label":"capture","nodes":[{"id":"target:draft","kind":"target","label":"Review"},{"id":"target:ready","kind":"target","label":"Review"}],"edges":[]}]})
    }
    fn scan_value() -> Value {
        json!({"versions":[{"id":"scan","label":"scan","nodes":[
            {"id":"module:a","kind":"service","label":"alpha","codeLinks":[{"path":"a.ts","symbol":"alpha","revision":"scan"}]},
            {"id":"module:b","kind":"service","label":"beta","codeLinks":[{"path":"b.ts","symbol":"beta","revision":"scan"}]}
        ],"edges":[{"from":"module:a","to":"module:b","type":"dependsOn","inferred":true}]}]})
    }
    fn candidate(score: f32, source: &str, revision: &str) -> RankedCandidate {
        RankedCandidate {
            object_id: "target:draft".into(),
            source_node_id: source.into(),
            path: format!("{source}.ts"),
            symbol: source.into(),
            revision: Some(revision.into()),
            score,
            matched_fields: vec!["label<->symbol".into()],
            competing_elsewhere: false,
            close_alternative: false,
        }
    }
    fn provenance() -> Value {
        json!({"extractor":"fastembed-rs","extractorVersion":"7.8.0","model":"AllMiniLML6V2Q","modelRevision":"751bff37182d3f1213fa05d7196b954e230abad9","inputDigest":"0".repeat(64)})
    }

    #[test]
    fn candidate_edges_are_inferred_and_lower_alternatives_unresolved() {
        let mut artifact = artifact_value();
        let ranked = vec![
            candidate(0.8, "module:a", "scan"),
            candidate(0.4, "module:b", "scan"),
        ];
        apply_candidate_edges(
            &mut artifact,
            "capture",
            &scan_value(),
            "scan",
            &ranked,
            &provenance(),
        )
        .unwrap();
        crate::validate(serde_json::to_string(&artifact).unwrap().as_bytes()).unwrap();
        let version = &artifact["versions"][0];
        assert!(version["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["id"] == "module:a"));
        let edges = version["edges"].as_array().unwrap();
        assert_eq!(edges.len(), 3); // one scan dependency plus two mapping candidates
        let mappings: Vec<_> = edges
            .iter()
            .filter(|e| e["from"] == "target:draft")
            .collect();
        assert_eq!(mappings.len(), 2);
        assert!(mappings.iter().all(|e| e["inferred"] == json!(true)));
        assert!(mappings[0]["confirmation"].is_null());
        assert_eq!(mappings[1]["confirmation"]["state"], "unresolved");
        assert_eq!(mappings[0]["mappingCandidate"]["model"], "AllMiniLML6V2Q");
        assert!((mappings[0]["mappingCandidate"]["score"].as_f64().unwrap() - 0.8).abs() < 0.0001);
    }

    #[test]
    fn source_preferred_by_another_object_is_not_a_confident_mapping() {
        let mut artifact = artifact_value();
        let mut competing = candidate(0.47, "module:a", "scan");
        competing.competing_elsewhere = true;
        let mut preferred = candidate(0.52, "module:a", "scan");
        preferred.object_id = "target:ready".into();
        let ranked = vec![competing.clone(), preferred];
        apply_candidate_edges(
            &mut artifact,
            "capture",
            &scan_value(),
            "scan",
            &ranked,
            &provenance(),
        )
        .unwrap();
        let edges = artifact["versions"][0]["edges"].as_array().unwrap();
        let draft_edge = edges
            .iter()
            .find(|e| e["from"] == "target:draft" && e["to"] == "module:a")
            .unwrap();
        assert_eq!(draft_edge["confirmation"]["state"], "unresolved");
        assert!(draft_edge["confirmation"]["note"]
            .as_str()
            .unwrap()
            .contains("another visible object"));
    }

    #[test]
    fn refreshed_scan_metadata_does_not_block_legacy_draft_reranking() {
        let mut artifact = artifact_value();
        artifact["versions"][0]["nodes"].as_array_mut().unwrap().push(json!({"id":"module:a","kind":"service","label":"alpha","codeLinks":[{"path":"a.ts","symbol":"alpha","revision":"scan"}]}));
        let mut scan = scan_value();
        scan["versions"][0]["nodes"][0]["pluginData"] =
            json!({"scan.extractor":"typescript-static-v1","scan.controls":"select:run"});
        apply_candidate_edges(&mut artifact, "capture", &scan, "scan", &[], &provenance()).unwrap();
        let nodes = artifact["versions"][0]["nodes"].as_array().unwrap();
        let module = nodes.iter().find(|node| node["id"] == "module:a").unwrap();
        assert_eq!(
            module["pluginData"]["scan.extractor"],
            "typescript-static-v1"
        );
    }

    #[test]
    fn scan_metadata_refresh_preserves_plugin_data_entry_limits() {
        let mut artifact = artifact_value();
        let data = (0..50)
            .map(|index| (format!("adapter.a{index:02}"), json!("x")))
            .collect::<serde_json::Map<_, _>>();
        artifact["versions"][0]["nodes"].as_array_mut().unwrap().push(json!({"id":"module:a","kind":"service","label":"alpha","codeLinks":[{"path":"a.ts","symbol":"alpha","revision":"scan"}],"pluginData":data}));
        let mut scan = scan_value();
        scan["versions"][0]["nodes"][0]["pluginData"] =
            json!({"scan.extractor":"typescript-static-v1","scan.controls":"select:run"});
        apply_candidate_edges(&mut artifact, "capture", &scan, "scan", &[], &provenance()).unwrap();
        crate::validate(&serde_json::to_vec(&artifact).unwrap()).unwrap();
    }

    #[test]
    fn scan_metadata_cap_overflow_preserves_adapter_entries_and_drops_scan_cache() {
        let mut artifact = artifact_value();
        let mut data = (0..49)
            .map(|index| (format!("adapter.a{index:02}"), json!("x")))
            .collect::<serde_json::Map<_, _>>();
        data.insert("scan.extractor".into(), json!("typescript-static-v1"));
        artifact["versions"][0]["nodes"].as_array_mut().unwrap().push(json!({"id":"module:a","kind":"service","label":"alpha","codeLinks":[{"path":"a.ts","symbol":"alpha","revision":"scan"}],"pluginData":data}));
        let mut scan = scan_value();
        scan["versions"][0]["nodes"][0]["pluginData"] =
            json!({"scan.extractor":"typescript-parser-v2","scan.controls":"select:run"});
        apply_candidate_edges(&mut artifact, "capture", &scan, "scan", &[], &provenance()).unwrap();
        crate::validate(&serde_json::to_vec(&artifact).unwrap()).unwrap();
        let nodes = artifact["versions"][0]["nodes"].as_array().unwrap();
        let module = nodes.iter().find(|node| node["id"] == "module:a").unwrap();
        let plugin_data = module["pluginData"]
            .as_object()
            .expect("adapter metadata remains");
        for index in 0..49 {
            let key = format!("adapter.a{index:02}");
            assert_eq!(plugin_data.get(&key), Some(&json!("x")));
        }
        assert!(
            !plugin_data.keys().any(|key| key.starts_with("scan.")),
            "{plugin_data:?}"
        );
    }

    #[test]
    fn scan_metadata_exact_fit_preserves_complete_scan_set() {
        let mut artifact = artifact_value();
        let data = (0..48)
            .map(|index| (format!("adapter.a{index:02}"), json!("x")))
            .collect::<serde_json::Map<_, _>>();
        artifact["versions"][0]["nodes"].as_array_mut().unwrap().push(json!({"id":"module:a","kind":"service","label":"alpha","codeLinks":[{"path":"a.ts","symbol":"alpha","revision":"scan"}],"pluginData":data}));
        let mut scan = scan_value();
        scan["versions"][0]["nodes"][0]["pluginData"] =
            json!({"scan.extractor":"typescript-parser-v2","scan.controls":"select:run"});
        apply_candidate_edges(&mut artifact, "capture", &scan, "scan", &[], &provenance()).unwrap();
        crate::validate(&serde_json::to_vec(&artifact).unwrap()).unwrap();
        let nodes = artifact["versions"][0]["nodes"].as_array().unwrap();
        let module = nodes.iter().find(|node| node["id"] == "module:a").unwrap();
        let plugin_data = module["pluginData"]
            .as_object()
            .expect("exact-fit metadata remains");
        assert_eq!(plugin_data.len(), 50);
        assert_eq!(plugin_data["scan.extractor"], "typescript-parser-v2");
        assert_eq!(plugin_data["scan.controls"], "select:run");
        assert_eq!(plugin_data["adapter.a00"], "x");
        assert_eq!(plugin_data["adapter.a47"], "x");
    }

    #[test]
    fn scan_refresh_ignores_non_scan_adapter_keys_when_counting_scan_facts() {
        let mut artifact = artifact_value();
        let data = (0..49)
            .map(|index| (format!("adapter.a{index:02}"), json!("x")))
            .collect::<serde_json::Map<_, _>>();
        artifact["versions"][0]["nodes"].as_array_mut().unwrap().push(json!({"id":"module:a","kind":"service","label":"alpha","codeLinks":[{"path":"a.ts","symbol":"alpha","revision":"scan"}],"pluginData":data}));
        let mut scan = scan_value();
        scan["versions"][0]["nodes"][0]["pluginData"] =
            json!({"adapter.a00":"scan-value","scan.extractor":"typescript-parser-v2"});
        apply_candidate_edges(&mut artifact, "capture", &scan, "scan", &[], &provenance()).unwrap();
        crate::validate(&serde_json::to_vec(&artifact).unwrap()).unwrap();
        let nodes = artifact["versions"][0]["nodes"].as_array().unwrap();
        let module = nodes.iter().find(|node| node["id"] == "module:a").unwrap();
        let plugin_data = module["pluginData"].as_object().expect("metadata remains");
        assert_eq!(plugin_data.len(), 50);
        assert_eq!(plugin_data["adapter.a00"], "x");
        assert_eq!(plugin_data["scan.extractor"], "typescript-parser-v2");
    }

    #[test]
    fn scan_refresh_without_metadata_clears_stale_scan_cache_only() {
        let mut artifact = artifact_value();
        let mut data = (0..2)
            .map(|index| (format!("adapter.a{index:02}"), json!("x")))
            .collect::<serde_json::Map<_, _>>();
        data.insert("scan.extractor".into(), json!("typescript-static-v1"));
        artifact["versions"][0]["nodes"].as_array_mut().unwrap().push(json!({"id":"module:a","kind":"service","label":"alpha","codeLinks":[{"path":"a.ts","symbol":"alpha","revision":"scan"}],"pluginData":data}));
        apply_candidate_edges(
            &mut artifact,
            "capture",
            &scan_value(),
            "scan",
            &[],
            &provenance(),
        )
        .unwrap();
        crate::validate(&serde_json::to_vec(&artifact).unwrap()).unwrap();
        let nodes = artifact["versions"][0]["nodes"].as_array().unwrap();
        let module = nodes.iter().find(|node| node["id"] == "module:a").unwrap();
        let plugin_data = module["pluginData"]
            .as_object()
            .expect("adapter metadata remains");
        assert_eq!(plugin_data.len(), 2);
        assert_eq!(plugin_data["adapter.a00"], "x");
        assert_eq!(plugin_data["adapter.a01"], "x");
        assert!(
            !plugin_data.keys().any(|key| key.starts_with("scan.")),
            "{plugin_data:?}"
        );
    }

    #[test]
    fn conflicting_scan_node_ids_are_rejected_instead_of_reused() {
        let mut artifact = artifact_value();
        artifact["versions"][0]["nodes"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"module:a","kind":"service","label":"old module"}));
        let error = apply_candidate_edges(
            &mut artifact,
            "capture",
            &scan_value(),
            "scan",
            &[],
            &provenance(),
        )
        .unwrap_err();
        assert!(error.contains("conflicts"), "{error}");
    }

    #[test]
    fn scan_confirmations_do_not_cross_into_the_artifact_draft() {
        let mut scan = scan_value();
        scan["versions"][0]["edges"][0]["confirmation"] =
            json!({"state":"confirmed","sinceVersion":"scan"});
        scan["versions"][0]["edges"][0]["inferred"] = false.into();
        let mut artifact = artifact_value();
        apply_candidate_edges(&mut artifact, "capture", &scan, "scan", &[], &provenance()).unwrap();
        let dependency = artifact["versions"][0]["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|edge| edge["type"] == "dependsOn")
            .unwrap();
        assert!(dependency["confirmation"].is_null());
        assert_eq!(dependency["inferred"], true);
        crate::validate(serde_json::to_string(&artifact).unwrap().as_bytes()).unwrap();
    }

    #[test]
    fn scan_stale_and_unresolved_warnings_survive_without_confirmation() {
        let mut scan = scan_value();
        scan["versions"][0]["edges"][0]["confirmation"] =
            json!({"state":"stale","note":"source moved","sinceVersion":"scan"});
        let mut artifact = artifact_value();
        apply_candidate_edges(&mut artifact, "capture", &scan, "scan", &[], &provenance()).unwrap();
        let dependency = artifact["versions"][0]["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|edge| edge["type"] == "dependsOn")
            .unwrap();
        assert_eq!(dependency["confirmation"]["state"], "stale");
        assert_eq!(dependency["confirmation"]["note"], "source moved");
        assert!(dependency["confirmation"]["sinceVersion"].is_null());
        assert_eq!(dependency["inferred"], true);
        crate::validate(serde_json::to_string(&artifact).unwrap().as_bytes()).unwrap();
    }

    #[test]
    fn capture_without_hotspots_has_no_visible_objects_to_rank() {
        let mut bundle = artifact_bundle();
        bundle["versions"][0]["capture"]["hotspots"] = json!([]);
        let error = artifact_objects(&bundle, "capture").unwrap_err();
        assert!(error.contains("no hotspots"), "{error}");
    }

    #[test]
    fn close_candidates_and_wrong_revisions_are_not_confident() {
        let mut artifact = artifact_value();
        let ranked = vec![
            candidate(0.8, "module:a", "scan"),
            candidate(0.79, "module:b", "wrong-scan"),
        ];
        apply_candidate_edges(
            &mut artifact,
            "capture",
            &scan_value(),
            "scan",
            &ranked,
            &provenance(),
        )
        .unwrap();
        let edges = artifact["versions"][0]["edges"].as_array().unwrap();
        let mappings: Vec<_> = edges
            .iter()
            .filter(|e| e["from"] == "target:draft")
            .collect();
        assert_eq!(mappings[0]["confirmation"]["state"], "unresolved");
        assert_eq!(mappings[1]["confirmation"]["state"], "stale");
    }
}
