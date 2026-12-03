use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    env, fmt, fs,
    io::{self, Read},
    net::SocketAddr,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
};

use cap_fs_ext::OpenOptionsSyncExt;
use cap_std::{ambient_authority, fs::{Dir as CapDir, OpenOptions as CapOpenOptions}};
use axum::{
    body::Bytes,
    extract::{Path as AxumPath, State},
    http::header::CONTENT_TYPE,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{
    de::{Error as DeError, MapAccess, Visitor},
    Deserialize, Deserializer, Serialize,
};
use serde_json::Value;

// Reject positional JSON arrays for object-typed fields: serde's derive
// accepts them, but raw-JSON consumers (the path query, the Inspector)
// read named keys and would disagree with the typed view. Capturing
// through Value would also collapse duplicate keys, so entries are
// checked explicitly.
struct StrictObject<T>(T);

impl<'de, T> Deserialize<'de> for StrictObject<T>
where
    T: Deserialize<'de>,
{
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(std::marker::PhantomData<T>);

        impl<'de, T> Visitor<'de> for ObjectVisitor<T>
        where
            T: Deserialize<'de>,
        {
            type Value = StrictObject<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("a JSON object with unique keys")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut object = serde_json::Map::new();
                while let Some((key, value)) = map.next_entry::<String, Value>()? {
                    if object.insert(key.clone(), value).is_some() {
                        return Err(A::Error::custom(format!("duplicate field `{key}`")));
                    }
                }
                T::deserialize(Value::Object(object))
                    .map(StrictObject)
                    .map_err(DeError::custom)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(std::marker::PhantomData))
    }
}

fn object_option<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: for<'any> Deserialize<'any>,
{
    Option::<StrictObject<T>>::deserialize(deserializer).map(|o| o.map(|s| s.0))
}

fn object_required<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: for<'any> Deserialize<'any>,
{
    StrictObject::<T>::deserialize(deserializer).map(|strict| strict.0)
}

fn object_list<'de, D>(deserializer: D) -> Result<Option<Vec<CodeLink>>, D::Error>
where
    D: Deserializer<'de>,
{
    Option::<Vec<StrictObject<CodeLink>>>::deserialize(deserializer)
        .map(|o| o.map(|v| v.into_iter().map(|s| s.0).collect()))
}
use sha2::{Digest, Sha256};
use tower_http::services::ServeDir;

mod adapters;
mod assets;
mod candidates;
mod capture;
mod confirm;
mod findings;
mod impact;
mod path_query;
mod project_index;
mod scan;

const USAGE: &str = "Usage:
  preview-provenance validate <bundle.json> [--source-root <dir>] [--source-revision <rev>]
  preview-provenance migrate <input-bundle.json> <output-bundle.json>
  preview-provenance inspect <bundle.json> <version-id> <object-id>
  preview-provenance index <bundle.json> <snapshot-id> [query]
  preview-provenance impact <bundle.json> <snapshot-id> <object-id>
  preview-provenance path <bundle.json> <snapshot-id> <from-id> <to-id> [--max-hops 1..8]
  preview-provenance review <bundle.json> <finding.json> [--reproduction <finding.json>]
  preview-provenance import codex <run.jsonl>
  preview-provenance import opencode export <session.json>
  preview-provenance import opencode run <run.jsonl>
  preview-provenance import claudecode <transcript.jsonl>
  preview-provenance import devin <session.json|session.jsonl>
      [--map sidecar.json] [--bundle bundle.json --snapshot id]
  preview-provenance scan <source-dir> [snapshot-id] [--into <bundle.json>]
  preview-provenance sync <source-dir> <bundle.json> [snapshot-id]
  preview-provenance pack <bundle.json> <output-dir>
  preview-provenance cache-candidate-model [--cache-dir <dir>]
  preview-provenance map-candidates <artifact-bundle> <artifact-snapshot> <scan-bundle> <scan-snapshot> [--cache-dir <dir>] [--top <n>] [--out <path>] [--format bundle|summary]
  preview-provenance check-mapping-proof <bundle.json> <snapshot-id> <object-id> [--finding <finding.json>]
  preview-provenance record-candidate-decision <ledger.json> <bundle.json> <snapshot-id> <object-id> <source-node-id> --decision confirmed|rejected [--note <text>]
  preview-provenance confirm <bundle.json> <snapshot-id> (<from-id> <to-id> [--type <type>] | --all)
  preview-provenance serve [bundle.json]
  preview-provenance [bundle.json]
  preview-provenance --help

Without a path, serve examples/demo.bundle.json.
Inspect shows the selected object and its direct edges as JSON.
Index lists or searches a selected snapshot without opening source files.
Review validates a local finding against a bundle and reports explicit links.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CliOutputFormat {
    Envelope,
    Legacy,
}

#[derive(Debug)]
struct CliError {
    code: &'static str,
    message: String,
    details: Option<Value>,
}

impl fmt::Display for CliError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CliError {}

impl From<io::Error> for CliError {
    fn from(error: io::Error) -> Self {
        let code = match error.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied => "input_unreadable",
            io::ErrorKind::InvalidData => "invalid_input",
            io::ErrorKind::FileTooLarge => "input_too_large",
            _ => "operation_failed",
        };
        cli_error(code, error.to_string())
    }
}

impl From<&str> for CliError {
    fn from(error: &str) -> Self {
        invalid_input(error)
    }
}

impl From<String> for CliError {
    fn from(error: String) -> Self {
        invalid_input(error)
    }
}

impl From<serde_json::Error> for CliError {
    fn from(error: serde_json::Error) -> Self {
        invalid_input(error)
    }
}

impl From<std::time::SystemTimeError> for CliError {
    fn from(error: std::time::SystemTimeError) -> Self {
        operation_failed(error)
    }
}

fn read_bundle_cli(path: &Path) -> Result<Vec<u8>, CliError> {
    read_bundle(path).map_err(|error| {
        let message = error.to_string();
        if error.kind() == io::ErrorKind::InvalidData && message.contains("invalid bundle") {
            invalid_bundle(error)
        } else if error.kind() == io::ErrorKind::InvalidData && message.contains("over the") {
            cli_error("input_too_large", message)
        } else if error.kind() == io::ErrorKind::InvalidData {
            invalid_input(error)
        } else {
            input_unreadable(error)
        }
    })
}

struct CliSuccess {
    command: &'static str,
    result: Value,
    legacy_text: Option<String>,
    warnings: Vec<String>,
}

fn cli_error(code: &'static str, message: impl Into<String>) -> CliError {
    CliError { code, message: message.into(), details: None }
}

fn usage_error() -> CliError {
    cli_error("invalid_usage", USAGE)
}

fn invalid_input(error: impl fmt::Display) -> CliError {
    cli_error("invalid_input", error.to_string())
}

fn input_unreadable(error: impl fmt::Display) -> CliError {
    cli_error("input_unreadable", error.to_string())
}

fn invalid_bundle(error: impl fmt::Display) -> CliError {
    cli_error("invalid_bundle", error.to_string())
}

fn write_failed(error: impl fmt::Display) -> CliError {
    cli_error("write_failed", error.to_string())
}

fn operation_failed(error: impl fmt::Display) -> CliError {
    cli_error("operation_failed", error.to_string())
}

fn review_cli_error(error: ReviewError) -> CliError {
    let code = match &error {
        ReviewError::InvalidFinding(_) => "invalid_finding",
        ReviewError::AnchorNotFound(_) => "anchor_not_found",
        ReviewError::BundleMismatch { .. } => "bundle_digest_mismatch",
    };
    let details = match &error {
        ReviewError::BundleMismatch { expected, actual } => Some(serde_json::json!({"expected": expected, "actual": actual})),
        _ => None,
    };
    CliError { code, message: error.to_string(), details }
}

fn classified_operation_error(error: impl fmt::Display) -> CliError {
    let message = error.to_string();
    let prefix = message.split(':').next().unwrap_or("");
    let code = match prefix {
        "invalid_query" | "missing_snapshot" | "missing_object" | "snapshot_not_found" | "object_not_found" => match prefix {
            "invalid_query" => "invalid_query",
            "missing_snapshot" => "missing_snapshot",
            "missing_object" => "missing_object",
            "snapshot_not_found" => "snapshot_not_found",
            _ => "object_not_found",
        },
        _ if message.contains("snapshot not found") || message.contains("unknown version id") || message.starts_with("no snapshot ") => "snapshot_not_found",
        _ if message.contains("object not found") || message.contains("unknown object id") => "object_not_found",
        _ if message.contains("must be valid UTF-8") => "invalid_input",
        _ if message.contains("unavailable") || message.contains("cache") => "unavailable",
        _ => "operation_failed",
    };
    cli_error(code, message)
}

fn migrate_cli_error(error: impl fmt::Display) -> CliError {
    let message = error.to_string();
    if message.starts_with("invalid bundle") {
        invalid_bundle(message)
    } else if message.starts_with("bundle schemaVersion is already semver") {
        invalid_input(message)
    } else if message.contains("readable ceiling") {
        cli_error("input_too_large", message)
    } else {
        operation_failed(message)
    }
}

fn import_cli_error(error: impl fmt::Display) -> CliError {
    let message = error.to_string();
    if message.starts_with("usage: import")
        || message.starts_with("--map expects")
        || message.starts_with("--bundle expects")
        || message.starts_with("--snapshot expects")
        || message.starts_with("--bundle and --snapshot must be supplied together")
    {
        usage_error()
    } else if message.starts_with("could not read ") {
        input_unreadable(message)
    } else if message.starts_with("bundle ") && message.contains("-byte limit") {
        cli_error("input_too_large", message)
    } else if message.starts_with("invalid bundle ") {
        invalid_bundle(message)
    } else {
        invalid_input(message)
    }
}

fn check_failed_error(report: Value) -> CliError {
    CliError {
        code: "check_failed",
        message: "mapping proof failed".into(),
        details: Some(serde_json::json!({"report": report})),
    }
}

fn cli_success(command: &'static str, result: Value, legacy_text: Option<String>) -> CliSuccess {
    CliSuccess { command, result, legacy_text, warnings: Vec::new() }
}

fn envelope_success(output: &CliSuccess) -> Value {
    let mut envelope = serde_json::json!({
        "schemaVersion": 1,
        "status": "success",
        "command": output.command,
        "result": output.result,
    });
    if !output.warnings.is_empty() {
        envelope["warnings"] = serde_json::json!(output.warnings);
    }
    envelope
}

fn envelope_error(command: &str, error: &CliError, warnings: &[String]) -> Value {
    let mut error_object = serde_json::json!({
        "code": error.code,
        "message": error.message,
    });
    if let Some(details) = &error.details {
        error_object["details"] = details.clone();
    }
    let mut envelope = serde_json::json!({
        "schemaVersion": 1,
        "status": "error",
        "command": command,
        "error": error_object,
    });
    if !warnings.is_empty() {
        envelope["warnings"] = serde_json::json!(warnings);
    }
    envelope
}

fn print_json(value: &Value) {
    println!("{}", serde_json::to_string_pretty(value).expect("serializing cli output cannot fail"));
}

fn print_cli_success(output: &CliSuccess, format: CliOutputFormat) {
    match format {
        CliOutputFormat::Envelope => print_json(&envelope_success(output)),
        CliOutputFormat::Legacy => {
            if let Some(text) = &output.legacy_text {
                println!("{text}");
            } else {
                print_json(&output.result);
            }
            for warning in &output.warnings {
                eprintln!("{warning}");
            }
        }
    }
}

fn print_cli_error(command: &str, error: &CliError, warnings: &[String], format: CliOutputFormat) {
    match format {
        CliOutputFormat::Envelope => print_json(&envelope_error(command, error, warnings)),
        CliOutputFormat::Legacy => {
            for warning in warnings {
                eprintln!("{warning}");
            }
            if error.code == "check_failed" {
                if let Some(report) = error.details.as_ref().and_then(|details| details.get("report")) {
                    print_json(report);
                    return;
                }
            }
            eprintln!("Error: {error}");
        }
    }
}

fn parse_output_format(args: &[std::ffi::OsString]) -> Result<(CliOutputFormat, Vec<std::ffi::OsString>), CliError> {
    let Some(first) = args.first().and_then(|arg| arg.to_str()) else {
        return Ok((CliOutputFormat::Envelope, args.to_vec()));
    };
    if first == "--output-format" {
        let Some(value) = args.get(1).and_then(|arg| arg.to_str()) else {
            return Err(usage_error());
        };
        let format = match value {
            "envelope" => CliOutputFormat::Envelope,
            "legacy" => CliOutputFormat::Legacy,
            _ => return Err(usage_error()),
        };
        return Ok((format, args.iter().skip(2).cloned().collect()));
    }
    if args.iter().any(|arg| arg.to_str() == Some("--output-format")) {
        return Err(usage_error());
    }
    Ok((CliOutputFormat::Envelope, args.to_vec()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bundle {
    schema_version: Value,
    versions: Vec<Version>,
}

pub(crate) const CURRENT_BUNDLE_SCHEMA_VERSION: &str = "1.0.0";

#[derive(Clone, Copy, Debug)]
enum SchemaCompatibility {
    LegacyV1,
    Current,
    CompatibleNewer,
}

impl SchemaCompatibility {
    fn as_str(&self) -> &'static str {
        match self {
            Self::LegacyV1 => "legacy-v1",
            Self::Current => "current",
            Self::CompatibleNewer => "compatible-newer",
        }
    }
}

#[derive(Debug)]
struct SchemaAssessment {
    input_version: String,
    compatibility: SchemaCompatibility,
}

fn parse_release_semver(text: &str) -> Result<(u64, u64, u64), String> {
    let (core, build) = match text.split_once('+') {
        Some((core, build)) => (core, Some(build)),
        None => (text, None),
    };
    if core.contains('-') {
        return Err(format!("unsupported pre-release schemaVersion {text}"));
    }
    if let Some(build) = build {
        let valid_build = !build.is_empty()
            && build.split('.').all(|part| {
                !part.is_empty()
                    && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            });
        if !valid_build {
            return Err(format!("malformed schemaVersion {text}"));
        }
    }
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return Err(format!("malformed schemaVersion {text}"));
    }
    let mut numbers = [0_u64; 3];
    for (index, part) in parts.iter().enumerate() {
        if part.is_empty()
            || !part.bytes().all(|byte| byte.is_ascii_digit())
            || (part.len() > 1 && part.starts_with('0'))
        {
            return Err(format!("malformed schemaVersion {text}"));
        }
        numbers[index] = part.parse::<u64>().map_err(|_| format!("malformed schemaVersion {text}"))?;
    }
    Ok((numbers[0], numbers[1], numbers[2]))
}

fn assess_schema_version(schema_version: &Value) -> Result<SchemaAssessment, String> {
    if let Some(integer) = schema_version.as_u64() {
        let input_version = integer.to_string();
        if integer == 1 {
            return Ok(SchemaAssessment {
                input_version,
                compatibility: SchemaCompatibility::LegacyV1,
            });
        }
        return Err(format!(
            "unsupported schemaVersion {integer}; expected legacy integer 1 or release semver {CURRENT_BUNDLE_SCHEMA_VERSION}"
        ));
    }
    let Some(text) = schema_version.as_str() else {
        return Err("schemaVersion must be legacy integer 1 or a release semver string".into());
    };
    let input_version = text.to_owned();
    let (major, minor, patch) = parse_release_semver(text)?;
    if major != 1 {
        return Err(format!(
            "unsupported schemaVersion {text}; major {major} is not compatible with major 1"
        ));
    }
    let current = parse_release_semver(CURRENT_BUNDLE_SCHEMA_VERSION).expect("current schema version is valid");
    let compatibility = if (major, minor, patch) == current {
        SchemaCompatibility::Current
    } else {
        SchemaCompatibility::CompatibleNewer
    };
    Ok(SchemaAssessment {
        input_version,
        compatibility,
    })
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Finding {
    schema_version: u64,
    #[serde(deserialize_with = "object_required")]
    anchor: FindingAnchor,
    title: String,
    reproduction: String,
    expected: String,
    actual: String,
    #[serde(
        default,
        deserialize_with = "present_option",
        skip_serializing_if = "Option::is_none"
    )]
    run_receipt: Option<Option<Value>>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FindingAnchor {
    snapshot_id: String,
    object_id: String,
    #[serde(
        default,
        deserialize_with = "present_option",
        skip_serializing_if = "Option::is_none"
    )]
    run_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "present_option",
        skip_serializing_if = "Option::is_none"
    )]
    candidate_id: Option<Option<String>>,
    /// Hex-encoded SHA-256 of the bundle file the finding was exported
    /// against. Absent (or explicit null) leaves the bundle unconfirmed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bundle_sha256: Option<String>,
}

// Preserve the existing wire distinction between an omitted field and explicit null.
fn present_option<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewReport<'a> {
    schema_version: u64,
    version_id: &'a str,
    finding: Finding,
    object: &'a Node,
    incoming_edges: Vec<&'a Edge>,
    outgoing_edges: Vec<&'a Edge>,
    linked_record_ids: BTreeSet<&'a str>,
    /// Record IDs reachable only through importer-asserted (inferred)
    /// edges. They are related, but the relationship is not confirmed.
    unconfirmed_record_ids: BTreeSet<&'a str>,
    link_status: LinkStatus,
    bundle_verification: BundleVerification,
    #[serde(skip_serializing_if = "Option::is_none")]
    finding_integrity: Option<findings::FindingIntegrity>,
    runtime_evidence: Value,
    later_reproduction: Value,
    scope: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum BundleVerification {
    /// The finding carries a SHA-256 that matches the loaded bundle bytes.
    Verified,
    /// The finding carries no digest; identical snapshot/object IDs do not
    /// prove this is the bundle it was exported from.
    LegacyUnverified,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum LinkStatus {
    DirectLinksFound,
    NoDirectLinks,
}

#[derive(Debug)]
enum ReviewError {
    InvalidFinding(String),
    AnchorNotFound(String),
    BundleMismatch { expected: String, actual: String },
}

impl fmt::Display for ReviewError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidFinding(reason) => write!(f, "invalid finding: {reason}"),
            Self::AnchorNotFound(reason) => {
                write!(f, "anchor not found in selected bundle: {reason}")
            }
            Self::BundleMismatch { expected, actual } => write!(
                f,
                "finding was exported against a different bundle \
                 (expected sha256 {expected}, got {actual})"
            ),
        }
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Version {
    id: String,
    label: String,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    capture: Option<capture::Capture>,
}

#[derive(Deserialize, Serialize)]
struct Node {
    id: String,
    label: String,
    kind: NodeKind,
    #[serde(
        rename = "contextLabel",
        default,
        deserialize_with = "deserialize_context_label",
        skip_serializing_if = "Option::is_none"
    )]
    context_label: Option<String>,
    #[serde(
        default,
        deserialize_with = "present_option",
        skip_serializing_if = "Option::is_none"
    )]
    status: Option<Option<NodeStatus>>,
    #[serde(default, rename = "description", skip_serializing)]
    _description: Option<String>,
    #[serde(default, rename = "content", skip_serializing)]
    _content: Option<String>,
    #[serde(default, skip_serializing)]
    source: Option<Value>,
    /// Controlled adapter/agent key-value channel (namespaced keys,
    /// bounded values). Never echoed into review output.
    #[serde(
        default,
        rename = "pluginData",
        deserialize_with = "object_option",
        skip_serializing
    )]
    plugin_data: Option<BTreeMap<String, String>>,
    /// Structured code anchors: a component/service's link to its
    /// implementation, one entry per location/language. Never echoed
    /// into review output (same exposure class as `source`).
    #[serde(
        default,
        rename = "codeLinks",
        deserialize_with = "object_list",
        skip_serializing
    )]
    code_links: Option<Vec<CodeLink>>,
    /// One recorded verification of the object this evidence links to,
    /// bound to a single revision. Valid only on evidence nodes.
    #[serde(
        default,
        rename = "check",
        deserialize_with = "object_option",
        skip_serializing
    )]
    check: Option<Check>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Check {
    revision: String,
    method: String,
    expected: String,
    observed: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CodeLink {
    path: String,
    symbol: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
}

fn single_line_label(value: &Value, max_chars: usize) -> Option<&str> {
    let label = value.as_str()?;
    if label
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
    {
        return None;
    }
    let label = label.trim();
    (!label.is_empty() && label.chars().take(max_chars + 1).count() <= max_chars).then_some(label)
}

fn deserialize_context_label<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    let value = Value::deserialize(deserializer)?;
    Ok(single_line_label(&value, 120).map(str::to_owned))
}

impl Node {
    /// A `source` label worth displaying: bounded single-line text, the
    /// same rule the project index applies. An empty string or a
    /// non-string value does not count.
    fn display_source(&self) -> Option<&str> {
        self.source
            .as_ref()
            .and_then(|value| single_line_label(value, 256))
    }
}

#[derive(Deserialize, Serialize)]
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

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum NodeStatus {
    Supported,
    Missing,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Edge {
    from: String,
    to: String,
    #[serde(rename = "type")]
    relation: Relation,
    /// Marks a relationship asserted by an importer rather than confirmed
    /// mapping. Serialized only when set so existing bundles stay unchanged.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    inferred: bool,
    /// Review lifecycle of the link, distinct from `inferred` (which marks
    /// its origin). Absent means the declared link stands as authored.
    #[serde(
        default,
        deserialize_with = "object_option",
        skip_serializing_if = "Option::is_none"
    )]
    confirmation: Option<Confirmation>,
    /// Provenance for a locally ranked candidate mapping. Unlike unknown
    /// adapter metadata, this controlled field is preserved in review output.
    #[serde(
        default,
        deserialize_with = "object_option",
        skip_serializing_if = "Option::is_none"
    )]
    mapping_candidate: Option<MappingCandidate>,
    /// Optional importer/reviewer annotation on the link itself.
    /// Accepted and validated, never echoed into review output.
    #[serde(default, skip_serializing)]
    note: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MappingCandidate {
    extractor: String,
    extractor_version: String,
    model: String,
    model_revision: String,
    input_digest: String,
    score: f32,
    path: String,
    symbol: String,
    matched_fields: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ranker: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ranker_version: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Confirmation {
    state: ConfirmationState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    since_version: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum ConfirmationState {
    Confirmed,
    Unresolved,
    Stale,
}

impl Edge {
    /// A link a receiver must not treat as confirmed: importer-asserted
    /// with no confirmation, or explicitly unresolved/stale. An explicit
    /// `confirmed` state overrides the `inferred` origin flag.
    fn is_unconfirmed(&self) -> bool {
        match &self.confirmation {
            Some(c) => c.state != ConfirmationState::Confirmed,
            None => self.inferred,
        }
    }
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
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

fn skip_json_whitespace(bytes: &[u8], mut index: usize) -> usize {
    while index < bytes.len() && matches!(bytes[index], b' ' | b'\n' | b'\r' | b'\t') {
        index += 1;
    }
    index
}

fn json_string_end(bytes: &[u8], start: usize) -> Result<usize, String> {
    if bytes.get(start) != Some(&b'"') {
        return Err("invalid bundle: expected object key".into());
    }
    let mut index = start + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'"' => return Ok(index),
            _ => index += 1,
        }
    }
    Err("invalid bundle: unterminated object key".into())
}

fn json_value_end(bytes: &[u8], start: usize) -> Result<usize, String> {
    let mut stream = serde_json::Deserializer::from_slice(&bytes[start..]).into_iter::<Value>();
    match stream.next() {
        Some(Ok(_)) => Ok(start + stream.byte_offset()),
        Some(Err(error)) => Err(format!("invalid bundle: {error}")),
        None => Err("invalid bundle: missing value".into()),
    }
}

fn root_schema_version_value_span(bytes: &[u8]) -> Result<(usize, usize), String> {
    let mut index = skip_json_whitespace(bytes, 0);
    if bytes.get(index) != Some(&b'{') {
        return Err("invalid bundle: root must be an object".into());
    }
    index += 1;
    loop {
        index = skip_json_whitespace(bytes, index);
        if bytes.get(index) == Some(&b'}') {
            return Err("invalid bundle: missing schemaVersion".into());
        }
        let key_start = index;
        let key_end = json_string_end(bytes, key_start)?;
        let key: String = serde_json::from_slice(&bytes[key_start..=key_end])
            .map_err(|error| format!("invalid bundle object key: {error}"))?;
        index = skip_json_whitespace(bytes, key_end + 1);
        if bytes.get(index) != Some(&b':') {
            return Err("invalid bundle: expected object colon".into());
        }
        let value_start = skip_json_whitespace(bytes, index + 1);
        let value_end = json_value_end(bytes, value_start)?;
        if key == "schemaVersion" {
            return Ok((value_start, value_end));
        }
        index = skip_json_whitespace(bytes, value_end);
        match bytes.get(index) {
            Some(b',') => index += 1,
            Some(b'}') => return Err("invalid bundle: missing schemaVersion".into()),
            _ => return Err("invalid bundle: expected object separator".into()),
        }
    }
}

fn ensure_migrated_size_readable(input_len: usize) -> Result<(), String> {
    let replacement_len = CURRENT_BUNDLE_SCHEMA_VERSION.len() + 2;
    let output_len = input_len + replacement_len - 1;
    if output_len as u64 > MAX_BUNDLE_BYTES {
        return Err(format!(
            "migrated bundle would exceed the {} MiB readable ceiling; nothing was written",
            MAX_BUNDLE_BYTES / (1024 * 1024)
        ));
    }
    Ok(())
}

fn migrate_bundle_bytes(bytes: &[u8]) -> Result<Vec<u8>, String> {
    findings::reject_duplicate_object_keys(bytes).map_err(|error| format!("invalid bundle: {error}"))?;
    validate(bytes).map_err(|error| format!("invalid bundle: {error}"))?;
    let schema_version: Value = serde_json::from_slice(bytes).map_err(|error| format!("invalid bundle: {error}"))?;
    let schema_version = schema_version.get("schemaVersion").cloned().ok_or("invalid bundle: missing schemaVersion")?;
    if schema_version.as_u64() != Some(1) {
        if schema_version.is_string() {
            return Err("bundle schemaVersion is already semver; migration is only needed for legacy integer 1".into());
        }
        return Err("invalid bundle: unsupported schemaVersion".into());
    }
    ensure_migrated_size_readable(bytes.len())?;
    let (start, end) = root_schema_version_value_span(bytes)?;
    let replacement = format!("\"{CURRENT_BUNDLE_SCHEMA_VERSION}\"");
    let mut migrated = Vec::with_capacity(bytes.len() + replacement.len());
    migrated.extend_from_slice(&bytes[..start]);
    migrated.extend_from_slice(replacement.as_bytes());
    migrated.extend_from_slice(&bytes[end..]);
    validate(&migrated).map_err(|error| format!("migration produced an invalid bundle: {error}"))?;
    Ok(migrated)
}

fn validate_bundle(bytes: &[u8]) -> Result<(Bundle, SchemaAssessment), String> {
    let bundle: Bundle = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let assessment = assess_schema_version(&bundle.schema_version)?;
    if bundle.versions.is_empty() {
        return Err("bundle must contain at least one version".into());
    }

    let mut version_ids = HashSet::new();
    let version_ids_all: HashSet<&str> = bundle.versions.iter().map(|v| v.id.as_str()).collect();
    for version in &bundle.versions {
        if version.id.trim().is_empty() || version.label.trim().is_empty() {
            return Err("version id and label must be nonempty".into());
        }
        if version.id.chars().count() > 128 {
            return Err("version id must be at most 128 characters".into());
        }
        if !version_ids.insert(version.id.as_str()) {
            return Err(format!("duplicate version id: {}", version.id));
        }
        let nodes = node_kinds(version)?;
        for node in &version.nodes {
            validate_node_channels(&version.id, node, &version_ids_all)?;
        }
        if let Some(capture) = &version.capture {
            capture
                .validate(&nodes)
                .map_err(|error| format!("version {} capture: {error}", version.id))?;
        }
        for (index, edge) in version.edges.iter().enumerate() {
            validate_edge(&version.id, index, edge, &nodes, &version_ids_all)?;
        }
    }
    Ok((bundle, assessment))
}

fn validate(bytes: &[u8]) -> Result<SchemaAssessment, String> {
    validate_bundle(bytes).map(|(_, assessment)| assessment)
}

const MAX_SOURCE_REFERENCES_IN_REPORT: usize = 200;

fn safe_source_relative_path(relative: &str) -> bool {
    if relative.trim().is_empty() || relative.contains('\\') {
        return false;
    }
    let path = Path::new(relative);
    !path.is_absolute()
        && path
            .components()
            .all(|component| matches!(component, Component::Normal(_) | Component::CurDir))
}

fn resolve_source_reference(
    source_dir: &CapDir,
    source_revision: Option<&str>,
    link: &CodeLink,
) -> (&'static str, Option<String>) {
    if let Some(revision) = source_revision {
        if link.revision.as_deref() != Some(revision) {
            let recorded = link.revision.as_deref().unwrap_or("<missing>");
            return (
                "staleRevision",
                Some(format!("recorded revision {recorded} does not match selected source revision {revision}")),
            );
        }
    }
    if !safe_source_relative_path(&link.path) {
        return (
            "invalidReference",
            Some("path must be a relative source-root path without parent traversal or backslashes".into()),
        );
    }
    let mut options = CapOpenOptions::new();
    options.read(true);
    options.nonblock(true);
    let mut file = match source_dir.open_with(&link.path, &options) {
        Ok(file) => file,
        Err(error) => {
            let message = error.to_string();
            if message.contains("escape") || message.contains("outside") {
                return (
                    "invalidReference",
                    Some("path resolves outside the selected source root".into()),
                );
            }
            return ("missingSource", Some(format!("source file is unavailable: {error}")));
        }
    };
    let metadata = match file.metadata() {
        Ok(metadata) => metadata,
        Err(error) => return ("missingSource", Some(format!("source file metadata is unavailable: {error}"))),
    };
    if !metadata.is_file() {
        return ("missingSource", Some("source path is not a file".into()));
    }
    let size = metadata.len();
    if size > MAX_BUNDLE_BYTES {
        return (
            "missingSource",
            Some(format!("source file is over the {} MiB readable ceiling", MAX_BUNDLE_BYTES / (1024 * 1024))),
        );
    }
    if !scan::source_language_supported(&link.path, link.language.as_deref()) {
        return (
            "notChecked",
            Some(format!(
                "language {} is not supported by the source syntax resolver",
                link.language.as_deref().unwrap_or("<unspecified>")
            )),
        );
    }
    let mut text = String::new();
    if let Err(error) = Read::take(&mut file, MAX_BUNDLE_BYTES + 1).read_to_string(&mut text) {
        return ("missingSource", Some(format!("source file cannot be read as UTF-8: {error}")));
    }
    if text.len() as u64 > MAX_BUNDLE_BYTES {
        return ("missingSource", Some("source file exceeded the readable ceiling".into()));
    }
    match scan::lookup_source_symbol(&text, &link.path, &link.symbol, link.language.as_deref()) {
        scan::SourceSymbolLookup::Found => ("resolved", None),
        scan::SourceSymbolLookup::NotFound => (
            "symbolNotFound",
            Some(format!("symbol {} is not declared in {}", link.symbol, link.path)),
        ),
        scan::SourceSymbolLookup::Ambiguous => (
            "ambiguousSymbol",
            Some(format!("multiple declarations of {} in {}", link.symbol, link.path)),
        ),
        scan::SourceSymbolLookup::Unparseable => (
            "invalidReference",
            Some(format!("source file {} cannot be completely parsed", link.path)),
        ),
        scan::SourceSymbolLookup::Unsupported => (
            "notChecked",
            Some("the syntax resolver does not support this symbol form".into()),
        ),
    }
}

fn source_resolution_report(
    bundle: &Bundle,
    source_root: Option<&Path>,
    source_revision: Option<&str>,
) -> Result<Value, CliError> {
    let mut counts = BTreeMap::<&str, usize>::from([
        ("total", 0),
        ("resolved", 0),
        ("staleRevision", 0),
        ("missingSource", 0),
        ("symbolNotFound", 0),
        ("ambiguousSymbol", 0),
        ("invalidReference", 0),
        ("notChecked", 0),
    ]);
    let mut references = Vec::new();
    let mut omitted = 0_usize;

    let source_dir = if let Some(root) = source_root {
        let metadata = fs::metadata(root).map_err(|error| {
            invalid_input(format!("source root {} cannot be read: {error}", root.display()))
        })?;
        if !metadata.is_dir() {
            return Err(invalid_input(format!("source root {} is not a directory", root.display())));
        }
        Some(CapDir::open_ambient_dir(root, ambient_authority()).map_err(|error| {
            invalid_input(format!("source root {} cannot be opened as a capability directory: {error}", root.display()))
        })?)
    } else {
        None
    };

    for version in &bundle.versions {
        for node in &version.nodes {
            for link in node.code_links.as_deref().unwrap_or(&[]) {
                *counts.get_mut("total").expect("total count exists") += 1;
                let (status, reason) = if let Some(source_dir) = source_dir.as_ref() {
                    resolve_source_reference(source_dir, source_revision, link)
                } else {
                    ("notChecked", Some("source root not supplied".into()))
                };
                *counts.get_mut(status).expect("source reference status count exists") += 1;
                if references.len() < MAX_SOURCE_REFERENCES_IN_REPORT {
                    let mut reference = serde_json::json!({
                        "snapshot": version.id,
                        "nodeId": node.id,
                        "path": link.path,
                        "symbol": link.symbol,
                        "status": status,
                    });
                    if let Some(revision) = &link.revision {
                        reference["revision"] = serde_json::json!(revision);
                    }
                    if let Some(reason) = reason {
                        reference["reason"] = serde_json::json!(reason);
                    }
                    references.push(reference);
                } else {
                    omitted += 1;
                }
            }
        }
    }

    let total = counts["total"];
    let resolved = counts["resolved"];
    let status = if source_root.is_none() {
        "notChecked"
    } else if total == 0 {
        "noReferences"
    } else if resolved == total {
        "resolved"
    } else {
        "issuesFound"
    };
    let mut report = serde_json::json!({
        "status": status,
        "revisionChecked": source_revision.is_some(),
        "counts": counts,
        "references": references,
        "referencesOmitted": omitted,
        "scope": "Syntactic source presence in the explicitly selected root only; the selected revision is caller-supplied and not independently verified; source authenticity, execution, behavior, and causality are not verified.",
    });
    if let Some(root) = source_root {
        report["root"] = serde_json::json!(root.display().to_string());
    }
    if let Some(revision) = source_revision {
        report["revision"] = serde_json::json!(revision);
    }
    Ok(report)
}

struct ValidateArgs {
    bundle: PathBuf,
    source_root: Option<PathBuf>,
    source_revision: Option<String>,
}

fn parse_validate_args(args: &[std::ffi::OsString]) -> Result<ValidateArgs, CliError> {
    if args.len() < 2 {
        return Err(usage_error());
    }
    let bundle = PathBuf::from(&args[1]);
    let mut source_root = None;
    let mut source_revision = None;
    let mut index = 2;
    while index < args.len() {
        let flag = args[index].to_str().ok_or_else(usage_error)?;
        let value = args.get(index + 1).ok_or_else(usage_error)?;
        match flag {
            "--source-root" => {
                source_root = Some(PathBuf::from(value));
            }
            "--source-revision" => {
                source_revision = Some(value.to_str().ok_or_else(usage_error)?.to_string());
            }
            _ => return Err(usage_error()),
        }
        index += 2;
    }
    if source_revision.is_some() && source_root.is_none() {
        return Err(usage_error());
    }
    Ok(ValidateArgs { bundle, source_root, source_revision })
}

/// Map of node id to kind for one version, rejecting blank or
/// over-long ids and duplicates.
fn node_kinds(version: &Version) -> Result<HashMap<&str, &NodeKind>, String> {
    let mut nodes = HashMap::new();
    for node in &version.nodes {
        if node.id.trim().is_empty() || node.label.trim().is_empty() {
            return Err(format!(
                "version {} has a blank node id or label",
                version.id
            ));
        }
        if node.id.chars().count() > 128 {
            return Err(format!(
                "version {} node id must be at most 128 characters",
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
    Ok(nodes)
}

/// The controlled adapter channels on one node: namespaced pluginData
/// and structured codeLinks, plus the evidence-only check record.
fn validate_node_channels(
    version_id: &str,
    node: &Node,
    version_ids: &HashSet<&str>,
) -> Result<(), String> {
    if let Some(check) = &node.check {
        if !matches!(node.kind, NodeKind::Evidence) {
            return Err(format!(
                "version {version_id} node {} check is valid only on evidence nodes",
                node.id
            ));
        }
        for (field, value, max) in [
            ("revision", check.revision.as_str(), 128),
            ("method", check.method.as_str(), 120),
            ("expected", check.expected.as_str(), 500),
        ] {
            if !single_line_text(value, max) {
                return Err(format!("version {version_id} node {} check.{field} must be 1 to {max} characters on one line", node.id));
            }
        }
        // observed may be empty: an explicitly identified check whose
        // execution did not occur is the legitimate "not run" state —
        // distinct from a record without a structured check at all.
        let observed = check.observed.as_str();
        if observed.chars().take(501).count() > 500
            || observed
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
        {
            return Err(format!("version {version_id} node {} check.observed must be at most 500 characters on one line", node.id));
        }
        if !version_ids.contains(check.revision.as_str()) {
            return Err(format!(
                "version {version_id} node {} check.revision is not a snapshot in this bundle: {}",
                node.id, check.revision
            ));
        }
    }
    if let Some(data) = &node.plugin_data {
        if data.len() > 50 {
            return Err(format!(
                "version {version_id} node {} pluginData exceeds 50 entries",
                node.id
            ));
        }
        for (key, value) in data {
            if !valid_plugin_key(key) {
                return Err(format!("version {version_id} node {} pluginData key must be namespaced (e.g. adapter.id): {key}", node.id));
            }
            if !single_line_text(value, 500) {
                return Err(format!("version {version_id} node {} pluginData[{key}] must be 1 to 500 characters on one line", node.id));
            }
        }
    }
    if let Some(links) = &node.code_links {
        if links.len() > 10 {
            return Err(format!(
                "version {version_id} node {} codeLinks exceeds 10 entries",
                node.id
            ));
        }
        for (index, link) in links.iter().enumerate() {
            if !valid_link_path(&link.path) {
                return Err(format!("version {version_id} node {} codeLinks[{index}].path must be 1 to 300 characters without quotes or control characters", node.id));
            }
            if !valid_symbol(&link.symbol) {
                return Err(format!("version {version_id} node {} codeLinks[{index}].symbol must be 1 to 100 characters without whitespace, quotes or control characters", node.id));
            }
            for (field, value, max) in [
                ("language", link.language.as_deref(), 30),
                ("revision", link.revision.as_deref(), 128),
            ] {
                if let Some(text) = value {
                    if !single_line_text(text, max) {
                        return Err(format!("version {version_id} node {} codeLinks[{index}].{field} must be 1 to {max} characters on one line", node.id));
                    }
                }
            }
        }
    }
    Ok(())
}

/// One edge: endpoints must exist in this version and fit the relation,
/// and the optional note/confirmation fields stay bounded.
fn validate_edge(
    version_id: &str,
    index: usize,
    edge: &Edge,
    nodes: &HashMap<&str, &NodeKind>,
    version_ids: &HashSet<&str>,
) -> Result<(), String> {
    let kind = |id: &str| {
        nodes.get(id).copied().ok_or_else(|| {
            format!("version {version_id} edge {index} references unknown node: {id}")
        })
    };
    if !edge.relation.accepts(kind(&edge.from)?, kind(&edge.to)?) {
        return Err(format!(
            "version {version_id} edge {index} has invalid endpoint kinds for {:?}: {} -> {}",
            edge.relation, edge.from, edge.to
        ));
    }
    if let Some(note) = &edge.note {
        if !single_line_text(note, 500) {
            return Err(format!(
                "version {version_id} edge {index} note must be 1 to 500 characters on one line"
            ));
        }
    }
    if let Some(candidate) = &edge.mapping_candidate {
        for (field, value, max) in [
            ("extractor", candidate.extractor.as_str(), 128),
            ("extractorVersion", candidate.extractor_version.as_str(), 128),
            ("model", candidate.model.as_str(), 128),
            ("modelRevision", candidate.model_revision.as_str(), 128),
            ("path", candidate.path.as_str(), 512),
            ("symbol", candidate.symbol.as_str(), 256),
        ] {
            if !single_line_text(value, max) {
                return Err(format!("version {version_id} edge {index} mappingCandidate.{field} must be 1 to {max} characters on one line"));
            }
        }
        for (field, value) in [("ranker", candidate.ranker.as_deref()), ("rankerVersion", candidate.ranker_version.as_deref())] {
            if let Some(value) = value {
                if !single_line_text(value, 128) {
                    return Err(format!("version {version_id} edge {index} mappingCandidate.{field} must be 1 to 128 characters on one line"));
                }
            }
        }
        if candidate.input_digest.len() != 64
            || !candidate.input_digest.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            return Err(format!("version {version_id} edge {index} mappingCandidate.inputDigest must be a lowercase sha256 hex digest"));
        }
        if !candidate.score.is_finite() || candidate.score.abs() > 1.0 {
            return Err(format!("version {version_id} edge {index} mappingCandidate.score must be a finite ranking score between -1 and 1"));
        }
        if candidate.matched_fields.len() > 32
            || candidate.matched_fields.iter().any(|field| !single_line_text(field, 128))
        {
            return Err(format!("version {version_id} edge {index} mappingCandidate.matchedFields must contain at most 32 bounded one-line entries"));
        }
    }
    if let Some(confirmation) = &edge.confirmation {
        for (field, value, max) in [
            ("note", confirmation.note.as_deref(), 500),
            ("sinceVersion", confirmation.since_version.as_deref(), 128),
        ] {
            if let Some(text) = value {
                if !single_line_text(text, max) {
                    return Err(format!("version {version_id} edge {index} confirmation.{field} must be 1 to {max} characters on one line"));
                }
            }
        }
        if let Some(since) = &confirmation.since_version {
            if !version_ids.contains(since.as_str()) {
                return Err(format!("version {version_id} edge {index} confirmation.sinceVersion is not a snapshot in this bundle: {since}"));
            }
        }
    }
    Ok(())
}

fn single_line_text(text: &str, max: usize) -> bool {
    !text.trim().is_empty()
        && text.chars().take(max + 1).count() <= max
        && !text
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

/// pluginData keys are namespaced: lowercase start, contain a dot with
/// non-empty segments (e.g. `adapter.id`, `locator.region`), 64 chars max.
fn valid_plugin_key(key: &str) -> bool {
    !key.is_empty()
        && key.chars().count() <= 64
        && key.split('.').count() >= 2
        && key.split('.').all(|segment| !segment.is_empty())
        && key.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn valid_link_path(path: &str) -> bool {
    !path.trim().is_empty()
        && path.chars().count() <= 300
        && !path
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '\''))
}

fn valid_symbol(symbol: &str) -> bool {
    !symbol.trim().is_empty()
        && symbol.chars().count() <= 100
        && !symbol
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '\''))
}

struct LiveBundle {
    bytes: Bytes,
    bundle: Arc<Bundle>,
    /// SHA-256 of `bytes`. Findings exported from the browser bind to this
    /// digest. Confirming one edge replaces it and writes the served file.
    sha256: String,
    /// Present only when `serve` was given an explicit bundle path. The
    /// built-in demo has no path and cannot be confirmed from the browser.
    path: Option<PathBuf>,
}

#[derive(Clone)]
struct ServerState {
    live: Arc<Mutex<LiveBundle>>,
    mode: &'static str,
}

impl ServerState {
    fn new(bytes: Vec<u8>, mode: &'static str, path: Option<PathBuf>) -> Self {
        let sha256 = sha256_hex(&bytes);
        let bundle = Arc::new(serde_json::from_slice(&bytes).expect("served bundle is valid JSON"));
        Self {
            live: Arc::new(Mutex::new(LiveBundle {
                bytes: Bytes::from(bytes),
                bundle,
                sha256,
                path,
            })),
            mode,
        }
    }

    fn read_live(&self) -> std::sync::MutexGuard<'_, LiveBundle> {
        self.live.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

async fn get_bundle(State(state): State<ServerState>) -> impl IntoResponse {
    let live = state.read_live();
    let writable = if live.path.is_some() { "true" } else { "false" };
    (
        [
            (CONTENT_TYPE.as_str(), "application/json; charset=utf-8"),
            ("x-preview-mode", state.mode),
            ("x-bundle-writable", writable),
        ],
        [("x-bundle-sha256", live.sha256.clone())],
        live.bytes.clone(),
    )
}

#[derive(Debug)]
enum BundleSelectionError {
    InvalidDigest,
    Missing,
    DigestMismatch,
    Unreadable(String),
    InvalidArchived(String),
}

impl BundleSelectionError {
    fn details(&self) -> (axum::http::StatusCode, &'static str, String) {
        match self {
            Self::InvalidDigest => (
                axum::http::StatusCode::BAD_REQUEST,
                "invalid_query",
                "bundle must be a sha256 hex digest".into(),
            ),
            Self::Missing => (
                axum::http::StatusCode::NOT_FOUND,
                "original_bundle_not_archived",
                "the requested original bundle bytes are not archived".into(),
            ),
            Self::DigestMismatch => (
                axum::http::StatusCode::CONFLICT,
                "original_bundle_digest_mismatch",
                "archived bundle bytes do not match their digest; the archive is not trustworthy"
                    .into(),
            ),
            Self::Unreadable(error) => (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                "original_bundle_unreadable",
                format!("archived bundle exists but cannot be read: {error}"),
            ),
            Self::InvalidArchived(error) => (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_archived_bundle",
                format!("archived bundle bytes are not a valid bundle: {error}"),
            ),
        }
    }
}

fn bundle_selection_response(error: BundleSelectionError) -> Response {
    let (status, code, message) = error.details();
    (
        status,
        Json(serde_json::json!({"error": {"code": code, "message": message}})),
    )
        .into_response()
}

enum SelectedBundle {
    Current(Arc<Bundle>),
    Archived(Bundle),
}

impl SelectedBundle {
    fn as_ref(&self) -> &Bundle {
        match self {
            Self::Current(bundle) => bundle.as_ref(),
            Self::Archived(bundle) => bundle,
        }
    }
}

/// Select the bundle a query runs against. The default is the server's
/// current bundle; an explicit digest selects byte-verified archived
/// original bytes, so reopening a finding never mixes the archived view
/// with the wrong graph.
fn select_bundle(
    state: &ServerState,
    store_root: &Path,
    digest: Option<&str>,
) -> Result<SelectedBundle, BundleSelectionError> {
    let live = state.read_live();
    let Some(requested) = digest else {
        return Ok(SelectedBundle::Current(Arc::clone(&live.bundle)));
    };
    if requested.len() != 64 || !requested.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(BundleSelectionError::InvalidDigest);
    }
    let normalized = requested.to_ascii_lowercase();
    if normalized == live.sha256 {
        return Ok(SelectedBundle::Current(Arc::clone(&live.bundle)));
    }
    drop(live);
    let bytes = findings::verified_archive(store_root, &normalized, sha256_hex).map_err(
        |error| match error {
            findings::VerifiedArchive::Missing => BundleSelectionError::Missing,
            findings::VerifiedArchive::DigestMismatch => BundleSelectionError::DigestMismatch,
            findings::VerifiedArchive::Unreadable(error) => BundleSelectionError::Unreadable(error),
        },
    )?;
    validate(&bytes).map_err(BundleSelectionError::InvalidArchived)?;
    let bundle = serde_json::from_slice(&bytes)
        .map_err(|error| BundleSelectionError::InvalidArchived(error.to_string()))?;
    Ok(SelectedBundle::Archived(bundle))
}

/// Documented ceiling for a bundle read into memory; keeps `serve <path>` from
/// exhausting memory on a huge file.
const MAX_BUNDLE_BYTES: u64 = 256 * 1024 * 1024;

fn read_bundle(path: &Path) -> io::Result<Vec<u8>> {
    // Reject oversized files from metadata first (no large allocation), then
    // still read with a hard ceiling so a file cannot grow past the cap
    // between the check and the read.
    let size = fs::metadata(path)
        .map_err(|e| io::Error::new(e.kind(), format!("could not read {}: {e}", path.display())))?
        .len();
    if size > MAX_BUNDLE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "bundle {} is {size} bytes, over the {MAX_BUNDLE_BYTES}-byte limit",
                path.display()
            ),
        ));
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|e| io::Error::new(e.kind(), format!("could not read {}: {e}", path.display())))?
        .take(MAX_BUNDLE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| io::Error::new(e.kind(), format!("could not read {}: {e}", path.display())))?;
    if bytes.len() as u64 > MAX_BUNDLE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "bundle {} is over the {MAX_BUNDLE_BYTES}-byte limit",
                path.display()
            ),
        ));
    }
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

enum FindingInput<'a> {
    Bare(&'a [u8]),
    StoreEnvelope {
        bytes: Vec<u8>,
        integrity: findings::FindingIntegrity,
    },
}

fn invalid_finding_schema() -> ReviewError {
    // The serde detail is deliberately dropped: it echoes the finding's own
    // field names and values back, and a finding is private content.
    ReviewError::InvalidFinding("finding does not match the schema".into())
}


type CellSet = std::collections::BTreeSet<(i32, i32)>;
type CandidateRow = (CellSet, String, CellSet);

fn cell_set(value: &Value) -> Option<CellSet> {
    let cells = value.as_array()?;
    if cells.len() > 64 {
        return None;
    }
    cells
        .iter()
        .map(|cell| {
            let pair = cell.as_array()?;
            if pair.len() != 2 {
                return None;
            }
            let x = pair[0].as_i64()?;
            let y = pair[1].as_i64()?;
            if x < i32::MIN as i64 || x > i32::MAX as i64 || y < i32::MIN as i64 || y > i32::MAX as i64 {
                return None;
            }
            Some((x as i32, y as i32))
        })
        .collect()
}

fn valid_receipt_id(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|text| !text.trim().is_empty() && text.chars().count() <= 128)
}

fn valid_receipt_timestamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    if !(bytes.len() == 24
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b'T'
        && bytes[13] == b':'
        && bytes[16] == b':'
        && bytes[19] == b'.'
        && bytes[23] == b'Z'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| matches!(index, 4 | 7 | 10 | 13 | 16 | 19 | 23) || byte.is_ascii_digit()))
    {
        return false;
    }
    let number = |start: usize, len: usize| {
        text[start..start + len].parse::<u32>().unwrap_or(u32::MAX)
    };
    let year = number(0, 4);
    let month = number(5, 2);
    let day = number(8, 2);
    let hour = number(11, 2);
    let minute = number(14, 2);
    let second = number(17, 2);
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 0,
    };
    (1..=days).contains(&day) && hour < 24 && minute < 60 && second < 60
}

fn validate_receipt_shape(receipt: &Value) -> Result<(), ReviewError> {
    let object = receipt.as_object().ok_or_else(invalid_finding_schema)?;
    const ALLOWED: [&str; 10] = [
        "schemaVersion", "kind", "provenance", "capturedAt", "runId", "snapshotId",
        "core", "installed", "occupied", "observations",
    ];
    if object.keys().any(|key| !ALLOWED.contains(&key.as_str())) {
        return Err(invalid_finding_schema());
    }
    for key in ALLOWED.iter().filter(|key| **key != "installed") {
        if !object.contains_key(*key) {
            return Err(invalid_finding_schema());
        }
    }
    if receipt["schemaVersion"].as_u64() != Some(1)
        || receipt["kind"].as_str() != Some("assembly-simulation")
        || receipt["provenance"].as_str() != Some("self-reported-workbench-observation")
        || !valid_receipt_id(&receipt["runId"])
        || !valid_receipt_id(&receipt["snapshotId"])
        || receipt["capturedAt"].as_str().is_none_or(|text| !valid_receipt_timestamp(text))
        || cell_set(&receipt["core"]).is_none()
        || cell_set(&receipt["occupied"]).is_none()
    {
        return Err(invalid_finding_schema());
    }
    if let Some(installed) = object.get("installed") {
        let keys = installed.as_object().ok_or_else(invalid_finding_schema)?;
        if keys.len() != 2
            || !valid_receipt_id(&installed["id"])
            || cell_set(&installed["cells"]).is_none()
        {
            return Err(invalid_finding_schema());
        }
    }
    let observations = receipt["observations"].as_array().ok_or_else(invalid_finding_schema)?;
    if observations.len() > 64 {
        return Err(invalid_finding_schema());
    }
    for observation in observations {
        let keys = observation.as_object().ok_or_else(invalid_finding_schema)?;
        if keys.len() != 3
            || !keys.contains_key("candidate")
            || !keys.contains_key("result")
            || !keys.contains_key("overlaps")
            || !matches!(observation["result"].as_str(), Some("overlap" | "no-edge-contact" | "placed"))
            || cell_set(&observation["overlaps"]).is_none()
        {
            return Err(invalid_finding_schema());
        }
        let candidate = observation["candidate"].as_object().ok_or_else(invalid_finding_schema)?;
        if candidate.len() != 2
            || !valid_receipt_id(&observation["candidate"]["id"])
            || cell_set(&observation["candidate"]["cells"]).is_none()
        {
            return Err(invalid_finding_schema());
        }
    }
    Ok(())
}

fn touches_core(cells: &CellSet, core: &CellSet) -> bool {
    cells.iter().any(|(x, y)| {
        x.checked_sub(1).is_some_and(|nx| core.contains(&(nx, *y)))
            || x.checked_add(1).is_some_and(|nx| core.contains(&(nx, *y)))
            || y.checked_sub(1).is_some_and(|ny| core.contains(&(*x, ny)))
            || y.checked_add(1).is_some_and(|ny| core.contains(&(*x, ny)))
    })
}

fn assess_receipt(receipt: &Value, finding: &Finding) -> Value {
    let mut conflicts = Vec::new();
    let anchor = &finding.anchor;
    let anchor_run = anchor.run_id.as_ref().and_then(|id| id.as_deref()).unwrap_or("");
    let anchor_candidate = anchor.candidate_id.as_ref().and_then(|id| id.as_deref());
    if receipt["runId"].as_str() != Some(anchor_run) {
        conflicts.push("/runReceipt/runId".to_string());
    }
    if receipt["snapshotId"].as_str() != Some(anchor.snapshot_id.as_str()) {
        conflicts.push("/runReceipt/snapshotId".to_string());
    }
    let core = cell_set(&receipt["core"]).unwrap();
    let observations = receipt["observations"].as_array().unwrap();
    let mut first_placed: Option<(String, CellSet)> = None;
    let mut candidate_rows: HashMap<String, CandidateRow> = HashMap::new();
    for (index, observation) in observations.iter().enumerate() {
        let id = observation["candidate"]["id"].as_str().unwrap().to_string();
        let cells = cell_set(&observation["candidate"]["cells"]).unwrap();
        let result = observation["result"].as_str().unwrap().to_string();
        let overlaps = cell_set(&observation["overlaps"]).unwrap();
        if let Some(previous) = candidate_rows.get(&id) {
            if previous != &(cells.clone(), result.clone(), overlaps.clone()) {
                conflicts.push("/runReceipt/observations".into());
            }
        } else {
            candidate_rows.insert(id.clone(), (cells.clone(), result.clone(), overlaps.clone()));
        }
        let intersection: std::collections::BTreeSet<_> = cells.intersection(&core).copied().collect();
        let expected = if !intersection.is_empty() {
            "overlap"
        } else if touches_core(&cells, &core) {
            "placed"
        } else {
            "no-edge-contact"
        };
        if result != expected || overlaps != intersection {
            conflicts.push(format!("/runReceipt/observations/{index}"));
        }
        if result == "placed" && first_placed.is_none() {
            first_placed = Some((id, cells));
        } else if result == "placed" && first_placed.is_some() {
            conflicts.push("/runReceipt/observations".into());
        }
    }
    if let Some(placed_index) = observations.iter().position(|o| o["result"] == "placed") {
        if placed_index + 1 != observations.len() {
            conflicts.push("/runReceipt/observations".into());
        }
    }
    if let Some(candidate) = anchor_candidate {
        if !candidate_rows.contains_key(candidate) {
            conflicts.push("/anchor/candidateId".into());
        }
    }
    if let Some((id, cells)) = &first_placed {
        if receipt["installed"]["id"].as_str() != Some(id.as_str())
            || cell_set(&receipt["installed"]["cells"]) != Some(cells.clone())
        {
            conflicts.push("/runReceipt/installed".into());
        }
    } else if !receipt["installed"].is_null() {
        conflicts.push("/runReceipt/installed".into());
    }
    let mut expected_occupied = core.clone();
    if let Some(installed_cells) = cell_set(&receipt["installed"]["cells"]) {
        expected_occupied.extend(installed_cells);
    } else if let Some((_, cells)) = &first_placed {
        expected_occupied.extend(cells.iter().copied());
    }
    if cell_set(&receipt["occupied"]) != Some(expected_occupied) {
        conflicts.push("/runReceipt/occupied".into());
    }
    if !conflicts.is_empty() {
        conflicts.sort();
        conflicts.dedup();
        return serde_json::json!({"status":"receiptInconsistent","runId":anchor_run,"conflicts":conflicts});
    }
    let mut summary = serde_json::json!({
        "observationCount": observations.len(),
    });
    if let Some((id, _)) = &first_placed {
        summary["installedCandidateId"] = serde_json::json!(id);
    }
    if let Some(candidate) = anchor_candidate {
        if let Some((_, result, _)) = candidate_rows.get(candidate) {
            summary["candidateResult"] = serde_json::json!(result);
        }
    }
    serde_json::json!({
        "status":"selfReportedConsistent",
        "runId": anchor_run,
        "candidateId": anchor_candidate,
        "receiptKind":"assembly-simulation",
        "receiptSummary": summary,
        "limits":"Self-reported observation of the built-in workbench assembly simulation. Checks cover the internal consistency of this receipt."
    })
}

fn validate_finding_fields(finding: &Finding) -> Result<(), ReviewError> {
    let anchor = &finding.anchor;
    let run_id = anchor.run_id.as_ref().and_then(|id| id.as_deref());
    let candidate_id = anchor.candidate_id.as_ref().and_then(|id| id.as_deref());
    if candidate_id.is_some() && run_id.is_none() {
        return Err(ReviewError::InvalidFinding(
            "anchor.candidateId requires anchor.runId".into(),
        ));
    }
    for (field, text, max) in [
        ("title", Some(finding.title.as_str()), 200),
        ("reproduction", Some(finding.reproduction.as_str()), 4000),
        ("expected", Some(finding.expected.as_str()), 4000),
        ("actual", Some(finding.actual.as_str()), 4000),
        ("anchor.snapshotId", Some(anchor.snapshot_id.as_str()), 128),
        ("anchor.objectId", Some(anchor.object_id.as_str()), 128),
        ("anchor.runId", run_id, 128),
        ("anchor.candidateId", candidate_id, 128),
    ] {
        if text.is_some_and(|value| {
            value.trim().is_empty() || value.chars().take(max + 1).count() > max
        }) {
            return Err(ReviewError::InvalidFinding(format!(
                "{field} must contain 1 to {max} characters and not be blank"
            )));
        }
    }
    if let Some(hash) = anchor.bundle_sha256.as_deref() {
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(ReviewError::InvalidFinding(
                "anchor.bundleSha256 must be 64 hex characters".into(),
            ));
        }
    }
    Ok(())
}


fn decode_finding(bytes: &[u8]) -> Result<Finding, serde_json::Error> {
    serde_json::from_slice::<StrictObject<Finding>>(bytes).map(|strict| strict.0)
}

fn validate_finding_for_save(finding_bytes: &[u8]) -> Result<(), String> {
    let finding: Finding = decode_finding(finding_bytes)
        .map_err(|_| "finding does not match the schema".to_string())?;
    validate_finding_fields(&finding).map_err(|e| e.to_string())?;
    runtime_evidence(&finding).map_err(|e| e.to_string())?;
    Ok(())
}

fn runtime_evidence(finding: &Finding) -> Result<Value, ReviewError> {
    let run_id = finding.anchor.run_id.as_ref().and_then(|id| id.as_deref());
    match finding.schema_version {
        1 => {
            if finding.run_receipt.is_some() {
                return Err(invalid_finding_schema());
            }
            Ok(serde_json::json!({"status": if run_id.is_some() { "receiptUnavailable" } else { "notReferenced" }}))
        }
        2 => {
            let Some(Some(receipt)) = finding.run_receipt.as_ref() else {
                return Err(invalid_finding_schema());
            };
            if run_id.is_none() {
                return Err(invalid_finding_schema());
            }
            validate_receipt_shape(receipt)?;
            Ok(assess_receipt(receipt, finding))
        }
        _ => Err(ReviewError::InvalidFinding(
            "unsupported finding schemaVersion; expected 1 or 2".into(),
        )),
    }
}

fn normalize_review_input<'a>(
    finding_bytes: &'a [u8],
    expected_store_id: Option<&str>,
) -> Result<(FindingInput<'a>, Finding), ReviewError> {
    if serde_json::from_slice::<Value>(finding_bytes).is_ok()
        && findings::reject_duplicate_object_keys(finding_bytes).is_err()
    {
        return Err(invalid_finding_schema());
    }
    if let Ok(finding) = decode_finding(finding_bytes) {
        return Ok((FindingInput::Bare(finding_bytes), finding));
    }
    let raw: Value = serde_json::from_slice(finding_bytes).map_err(|e| {
        ReviewError::InvalidFinding(format!(
            "finding does not match the schema (line {}, column {})",
            e.line(),
            e.column()
        ))
    })?;
    if let Some(version) = raw.get("envelopeVersion") {
        if version.as_u64() != Some(2) {
            return Err(ReviewError::InvalidFinding(
                "unsupported finding envelope version".into(),
            ));
        }
        let submitted = raw["submittedJson"]
            .as_str()
            .ok_or_else(|| ReviewError::InvalidFinding("stored finding is missing submitted bytes".into()))?;
        let bytes = submitted.as_bytes().to_vec();
        if findings::reject_duplicate_object_keys(&bytes).is_err() {
            return Err(invalid_finding_schema());
        }
        let actual_id = sha256_hex(&bytes);
        let embedded_id = raw["meta"]["findingId"].as_str().ok_or_else(|| {
            ReviewError::InvalidFinding("stored finding is missing its finding ID".into())
        })?;
        let id_matches = embedded_id.eq_ignore_ascii_case(&actual_id)
            && expected_store_id
                .map(|expected| expected.eq_ignore_ascii_case(&actual_id))
                .unwrap_or(true);
        if !id_matches {
            return Err(ReviewError::InvalidFinding(
                "stored finding bytes do not match their finding ID".into(),
            ));
        }
        let finding = decode_finding(&bytes)
            .map_err(|_| invalid_finding_schema())?;
        return Ok((
            FindingInput::StoreEnvelope {
                bytes,
                integrity: findings::FindingIntegrity::Rehashed,
            },
            finding,
        ));
    }
    if raw.get("finding").is_some()
        && raw.get("meta").is_some()
        && raw.get("schemaVersion").is_none()
    {
        let finding = serde_json::from_value(raw["finding"].clone())
            .map_err(|_| invalid_finding_schema())?;
        return Ok((
            FindingInput::StoreEnvelope {
                bytes: Vec::new(),
                integrity: findings::FindingIntegrity::LegacyUnrehashable,
            },
            finding,
        ));
    }
    Err(invalid_finding_schema())
}

fn compare_later_reproduction(
    finding: &Finding,
    reproduction: Option<(&[u8], Option<&str>)>,
) -> Value {
    let Some((bytes, expected_store_id)) = reproduction else {
        return serde_json::json!({"status":"notSupplied"});
    };
    let not_comparable = |reason: &str| {
        serde_json::json!({"status":"notComparable","reason":reason})
    };
    let (_, reproduction_finding) = match normalize_review_input(bytes, expected_store_id) {
        Ok(parsed) => parsed,
        Err(_) => return not_comparable("the later reproduction could not be decoded as a supported finding"),
    };
    if validate_finding_fields(&reproduction_finding).is_err() {
        return not_comparable("the later reproduction is not a valid finding");
    }
    let evidence = match runtime_evidence(&reproduction_finding) {
        Ok(evidence) => evidence,
        Err(_) => return not_comparable("the later reproduction receipt is malformed or unsupported"),
    };
    if evidence["status"] != "selfReportedConsistent" {
        return not_comparable("the later reproduction lacks a consistent self-reported receipt");
    }
    let same_digest = match (
        finding.anchor.bundle_sha256.as_deref(),
        reproduction_finding.anchor.bundle_sha256.as_deref(),
    ) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        _ => false,
    };
    if !same_digest
        || finding.anchor.snapshot_id != reproduction_finding.anchor.snapshot_id
        || finding.anchor.object_id != reproduction_finding.anchor.object_id
    {
        return not_comparable("the later reproduction is not bound to the same bundle, snapshot and object");
    }
    let original_run = finding.anchor.run_id.as_ref().and_then(|id| id.as_deref());
    let reproduction_run = reproduction_finding.anchor.run_id.as_ref().and_then(|id| id.as_deref());
    let (Some(original_run), Some(reproduction_run)) = (original_run, reproduction_run) else {
        return not_comparable("the findings do not both identify original runs");
    };
    if finding.schema_version == 2 {
        let original_receipt_run = finding
            .run_receipt
            .as_ref()
            .and_then(|receipt| receipt.as_ref())
            .and_then(|receipt| receipt.get("runId"))
            .and_then(Value::as_str);
        if original_receipt_run != Some(original_run) {
            return not_comparable("the original finding's receipt does not agree with its original run reference");
        }
    }
    if original_run == reproduction_run {
        return not_comparable("the later reproduction does not identify a distinct run");
    }
    serde_json::json!({
        "status":"supplied",
        "runId": reproduction_run,
        "receiptSummary": evidence["receiptSummary"],
    })
}

#[cfg(test)]
fn review<'a>(
    bundle: &'a Bundle,
    bundle_bytes: &[u8],
    finding_bytes: &[u8],
) -> Result<ReviewReport<'a>, ReviewError> {
    review_with_store_id(bundle, bundle_bytes, finding_bytes, None)
}

#[cfg(test)]
fn review_with_store_id<'a>(
    bundle: &'a Bundle,
    bundle_bytes: &[u8],
    finding_bytes: &[u8],
    expected_store_id: Option<&str>,
) -> Result<ReviewReport<'a>, ReviewError> {
    review_with_comparison(bundle, bundle_bytes, finding_bytes, expected_store_id, None)
}

#[cfg(test)]
fn review_with_reproduction<'a>(
    bundle: &'a Bundle,
    bundle_bytes: &[u8],
    finding_bytes: &[u8],
    reproduction: Option<(&[u8], Option<&str>)>,
) -> Result<ReviewReport<'a>, ReviewError> {
    review_with_comparison(bundle, bundle_bytes, finding_bytes, None, reproduction)
}

fn review_with_comparison<'a>(
    bundle: &'a Bundle,
    bundle_bytes: &[u8],
    finding_bytes: &[u8],
    expected_store_id: Option<&str>,
    reproduction: Option<(&[u8], Option<&str>)>,
) -> Result<ReviewReport<'a>, ReviewError> {
    let (input, finding) = normalize_review_input(finding_bytes, expected_store_id)?;
    let finding_integrity = match &input {
        FindingInput::Bare(original) => {
            debug_assert_eq!(*original, finding_bytes);
            None
        }
        FindingInput::StoreEnvelope { bytes, integrity } => {
            debug_assert!(*integrity == findings::FindingIntegrity::LegacyUnrehashable || !bytes.is_empty());
            Some(*integrity)
        }
    };
    validate_finding_fields(&finding)?;
    let anchor = &finding.anchor;
    let runtime_evidence = runtime_evidence(&finding)?;
    // Verify the handoff bundle before resolving the anchor: identical
    // snapshot/object IDs in a substituted bundle must not produce a report.
    let bundle_verification = match anchor.bundle_sha256.as_deref() {
        Some(expected) => {
            let actual = sha256_hex(bundle_bytes);
            if !expected.eq_ignore_ascii_case(&actual) {
                return Err(ReviewError::BundleMismatch {
                    expected: expected.to_owned(),
                    actual,
                });
            }
            BundleVerification::Verified
        }
        None => BundleVerification::LegacyUnverified,
    };

    let version = bundle
        .versions
        .iter()
        .find(|version| version.id == anchor.snapshot_id)
        .ok_or_else(|| {
            ReviewError::AnchorNotFound(format!("unknown version id: {}", anchor.snapshot_id))
        })?;
    let object = version
        .nodes
        .iter()
        .find(|node| node.id == anchor.object_id)
        .ok_or_else(|| {
            ReviewError::AnchorNotFound(format!(
                "unknown object id in version {}: {}",
                version.id, anchor.object_id
            ))
        })?;
    let incoming_edges: Vec<_> = version
        .edges
        .iter()
        .filter(|edge| edge.to == object.id)
        .collect();
    let outgoing_edges: Vec<_> = version
        .edges
        .iter()
        .filter(|edge| edge.from == object.id)
        .collect();
    let is_record = |id: &str| {
        version.nodes.iter().any(|node| {
            node.id == id
                && matches!(
                    node.kind,
                    NodeKind::Action | NodeKind::Evidence | NodeKind::Session | NodeKind::Agent
                )
        })
    };
    let linked_record_ids: BTreeSet<_> = outgoing_edges
        .iter()
        .filter(|edge| {
            !edge.is_unconfirmed()
                && matches!(
                    edge.relation,
                    Relation::DocumentedBy | Relation::SupportedBy
                )
        })
        .map(|edge| edge.to.as_str())
        .chain(
            incoming_edges
                .iter()
                .filter(|edge| !edge.is_unconfirmed() && matches!(edge.relation, Relation::Affects))
                .map(|edge| edge.from.as_str()),
        )
        .filter(|id| is_record(id))
        .collect();
    let unconfirmed_record_ids: BTreeSet<_> = outgoing_edges
        .iter()
        .filter(|edge| {
            edge.is_unconfirmed()
                && matches!(
                    edge.relation,
                    Relation::DocumentedBy | Relation::SupportedBy
                )
        })
        .map(|edge| edge.to.as_str())
        .chain(
            incoming_edges
                .iter()
                .filter(|edge| edge.is_unconfirmed() && matches!(edge.relation, Relation::Affects))
                .map(|edge| edge.from.as_str()),
        )
        .filter(|id| is_record(id) && !linked_record_ids.contains(id))
        .collect();
    let link_status = if linked_record_ids.is_empty() {
        LinkStatus::NoDirectLinks
    } else {
        LinkStatus::DirectLinksFound
    };
    let later_reproduction = compare_later_reproduction(&finding, reproduction);
    Ok(ReviewReport {
        schema_version: 1,
        version_id: &version.id,
        finding,
        object,
        incoming_edges,
        outgoing_edges,
        linked_record_ids,
        unconfirmed_record_ids,
        link_status,
        bundle_verification,
        finding_integrity,
        runtime_evidence,
        later_reproduction,
        scope: "Explicit direct bundle links only; runtime, source authenticity and causality are not verified.",
    })
}

/// `confirm` edits the bundle file in place as a JSON value tree, so
/// hand-authored formatting of untouched content and unknown fields survive.
/// The command never writes anything but the bundle it was given.
fn confirm_command(args: &[std::ffi::OsString]) -> Result<Value, CliError> {
    let strs: Vec<&str> = args.iter().filter_map(|a| a.to_str()).collect();
    let (path, snapshot, from, to, relation, all) = match strs.as_slice() {
        ["confirm", path, snapshot, "--all"] => (path, snapshot, None, None, None, true),
        ["confirm", path, snapshot, from, to] => {
            (path, snapshot, Some(from), Some(to), None, false)
        }
        ["confirm", path, snapshot, from, to, "--type", relation] => {
            (path, snapshot, Some(from), Some(to), Some(relation), false)
        }
        _ => return Err(usage_error()),
    };
    let bundle_path = Path::new(path);
    let bytes = read_bundle_cli(bundle_path)?;
    let mut bundle: Value = serde_json::from_slice(&bytes)?;
    let changed = confirm::confirm_edges(
        &mut bundle,
        snapshot,
        from.copied(),
        to.copied(),
        relation.copied(),
        all,
    )
    .map_err(io::Error::other)?;
    if changed > 0 {
        let written = serde_json::to_string_pretty(&bundle)?;
        if written.len() as u64 > MAX_BUNDLE_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::FileTooLarge,
                format!(
                    "confirmed bundle would exceed the {} MiB readable ceiling; nothing was written",
                    MAX_BUNDLE_BYTES / (1024 * 1024)
                ),
            )
            .into());
        }
        // Write through the canonical path so a bundle reached through a
        // symlink is replaced at its target — the link itself must survive.
        let target = fs::canonicalize(bundle_path).unwrap_or_else(|_| bundle_path.to_path_buf());
        // Write-then-rename: a failed write must never truncate the only
        // copy of the bundle. Permissions carry over — replacing a 0600
        // bundle with a umask-default file would widen its readership.
        let tmp = target.with_extension(format!("confirm-{}-tmp", std::process::id()));
        // Creation is separate from the rest: if create_new fails because
        // the path already exists, that file is not ours and must survive.
        let created = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp);
        let mut file = created.map_err(write_failed)?;
        let result = (|| -> io::Result<()> {
            // Restrict before any content lands: the temp copy holds private
            // bundle bytes and must never be wider than the original.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
            }
            std::io::Write::write_all(&mut file, written.as_bytes())?;
            drop(file);
            if let Ok(metadata) = fs::metadata(&target) {
                let _ = fs::set_permissions(&tmp, metadata.permissions());
            }
            fs::rename(&tmp, &target)?;
            Ok(())
        })();
        if result.is_err() {
            // A failed write must not litter the directory with stale copies
            // that a later retry under a different process id cannot see.
            // Only files this command created are removed — never one that
            // already existed at the temp path.
            let _ = fs::remove_file(&tmp);
        }
        result.map_err(write_failed)?;
    }
    Ok(serde_json::json!({
        "status": if changed > 0 { "confirmed" } else { "noChange" },
        "snapshot": snapshot,
        "edgesConfirmed": changed,
        "scope": "Confirmation records a reviewer's decision; it is not verification of the linked behavior.",
    }))
}

fn same_file(a: &Path, b: &Path) -> bool {
    let (Ok(ma), Ok(mb)) = (fs::metadata(a), fs::metadata(b)) else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ma.dev() == mb.dev() && ma.ino() == mb.ino()
    }
    #[cfg(not(unix))]
    {
        let _ = (ma, mb);
        fs::canonicalize(a).ok() == fs::canonicalize(b).ok()
    }
}

fn write_new_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(path)?;
    let result = (|| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        std::io::Write::write_all(&mut file, bytes)
    })();
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

fn write_file_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let tmp = target.with_extension(format!("write-{}-tmp", std::process::id()));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let result = (|| -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
        }
        std::io::Write::write_all(&mut file, bytes)?;
        drop(file);
        if let Ok(metadata) = fs::metadata(&target) {
            let _ = fs::set_permissions(&tmp, metadata.permissions());
        }
        fs::rename(&tmp, &target)?;
        Ok(())
    })();
    if result.is_err() { let _ = fs::remove_file(&tmp); }
    result
}

fn candidate_edge_key(edge: &Value) -> String {
    format!("{}\u{1f}{}\u{1f}{}", edge["from"].as_str().unwrap_or(""), edge["to"].as_str().unwrap_or(""), edge["type"].as_str().unwrap_or(""))
}

fn candidate_summary(artifact: &Value, artifact_snapshot: &str, scan_snapshot: &str, output_path: &str, provenance: &Value, preexisting_candidates: &BTreeSet<String>) -> Value {
    let version = artifact["versions"].as_array().into_iter().flatten()
        .find(|version| version["id"].as_str() == Some(artifact_snapshot));
    let mut objects = Vec::new();
    let mut count = 0usize;
    if let Some(version) = version {
        let object_ids: BTreeSet<&str> = version["edges"].as_array().into_iter().flatten()
            .filter(|edge| edge.get("mappingCandidate").is_some())
            .filter_map(|edge| edge["from"].as_str()).collect();
        for object_id in object_ids {
            let mut rows: Vec<_> = version["edges"].as_array().into_iter().flatten()
                .filter(|edge| edge["from"].as_str() == Some(object_id) && edge.get("mappingCandidate").is_some())
                .collect();
            rows.sort_by(|a,b| b["mappingCandidate"]["score"].as_f64().partial_cmp(&a["mappingCandidate"]["score"].as_f64()).unwrap_or(std::cmp::Ordering::Equal));
            let candidates: Vec<_> = rows.iter().enumerate().map(|(index, edge)| {
                count += 1;
                let state = edge["confirmation"]["state"].as_str().unwrap_or("candidate");
                let mut row = serde_json::json!({
                    "rank": index+1,
                    "sourceNodeId": edge["to"],
                    "path": edge["mappingCandidate"]["path"],
                    "symbol": edge["mappingCandidate"]["symbol"],
                    "score": edge["mappingCandidate"]["score"],
                    "state": state,
                    "matchedFields": edge["mappingCandidate"]["matchedFields"],
                    "inputDigest": edge["mappingCandidate"]["inputDigest"],
                    "modelRevision": edge["mappingCandidate"]["modelRevision"],
                    "ranker": edge["mappingCandidate"]["ranker"],
                    "rankerVersion": edge["mappingCandidate"]["rankerVersion"],
                });
                if let Some(note) = edge["confirmation"]["note"].as_str() { row["reason"] = note.into(); }
                row
            }).collect();
            objects.push(serde_json::json!({"objectId":object_id,"candidates":candidates}));
        }
    }
    let retained=artifact["versions"].as_array().into_iter().flatten()
        .filter(|v| v["id"].as_str()==Some(artifact_snapshot))
        .flat_map(|v| v["edges"].as_array().into_iter().flatten())
        .filter(|e| e.get("mappingCandidate").is_some() && e["confirmation"]["state"].as_str()==Some("confirmed") && preexisting_candidates.contains(&candidate_edge_key(e)))
        .count();
    serde_json::json!({
        "schemaVersion":1,
        "status":"drafted",
        "retainedCandidateCount":retained,
        "artifactSnapshot":artifact_snapshot,
        "scanSnapshot":scan_snapshot,
        "outputPath":output_path,
        "candidateCount":count,
        "provenance":provenance,
        "objects":objects,
        "limits":"Candidate ranking is inferred ordering only; it never confirms implementation ownership or runtime behavior."
    })
}

fn check_mapping_proof_command(args: &[std::ffi::OsString]) -> Result<Value, CliError> {
    if args.len() != 4 && args.len() != 6 { return Err(usage_error()) }
    let finding_path = if args.len() == 6 {
        if args[4] != "--finding" { return Err(usage_error()) }
        Some(Path::new(&args[5]))
    } else { None };
    let bundle_path=Path::new(&args[1]);
    let snapshot=args[2].to_str().ok_or("snapshot id must be valid UTF-8")?;
    let object_id=args[3].to_str().ok_or("object id must be valid UTF-8")?;
    let bytes=read_bundle_cli(bundle_path)?;
    let value: Value=serde_json::from_slice(&bytes)?;
    let mut failures=Vec::<String>::new();
    let version=value["versions"].as_array().into_iter().flatten().find(|v| v["id"].as_str()==Some(snapshot));
    if version.is_none() { failures.push("snapshotNotFound".into()) }
    let mut confirmed=Vec::new();
    let mut noncandidate_confirmed=0usize;
    let mut unresolved=0usize;
    if let Some(version) = version {
        if !version["nodes"].as_array().into_iter().flatten().any(|n| n["id"].as_str()==Some(object_id)) { failures.push("objectNotFound".into()) }
        let kinds: std::collections::HashMap<&str,&str>=version["nodes"].as_array().into_iter().flatten().filter_map(|n| Some((n["id"].as_str()?,n["kind"].as_str()?))).collect();
        for edge in version["edges"].as_array().into_iter().flatten().filter(|e| e["from"].as_str()==Some(object_id)) {
            if edge.get("mappingCandidate").is_some() && edge["confirmation"]["state"].as_str()==Some("unresolved") { unresolved+=1 }
            if edge["type"].as_str()==Some("calls") && edge["confirmation"]["state"].as_str()==Some("confirmed") {
                let to=edge["to"].as_str().unwrap_or("");
                if matches!(kinds.get(to),Some(&"service"|&"component")) {
                    if edge.get("mappingCandidate").is_some() { confirmed.push(edge.clone()) } else { noncandidate_confirmed+=1 }
                }
            }
        }
    }
    if confirmed.is_empty() { failures.push("zeroConfirmedCandidateSourceEdges".into()) }
    if confirmed.len()>1 { failures.push("multipleConfirmedCandidateSourceEdges".into()) }
    let mut review_status=Value::Null;
    if let Some(path)=finding_path {
        let finding_bytes=fs::read(path)?;
        let typed: Bundle=serde_json::from_slice(&bytes)?;
        match review_with_comparison(&typed,&bytes,&finding_bytes,None,None) {
            Ok(report)=>{
                if report.finding.anchor.snapshot_id!=snapshot || report.finding.anchor.object_id!=object_id { failures.push("findingAnchorMismatch".into()) }
                if !matches!(report.bundle_verification,BundleVerification::Verified) { failures.push("bundleDigestNotVerified".into()) }
                review_status=serde_json::to_value(&report).unwrap_or(Value::Null);
            }
            Err(error)=>{ failures.push(format!("findingReviewFailed: {error}")) }
        }
    }
    let passed=failures.is_empty();
    let links:Vec<_>=confirmed.iter().map(|e|serde_json::json!({"from":e["from"],"to":e["to"],"type":e["type"],"path":e["mappingCandidate"]["path"],"score":e["mappingCandidate"]["score"]})).collect();
    let report = serde_json::json!({
        "schemaVersion":1,"status":if passed{"passed"}else{"failed"},"snapshotId":snapshot,"objectId":object_id,
        "confirmedCandidateSourceLinkCount":confirmed.len(),"confirmedCandidateSourceLinks":links,"confirmedNonCandidateSourceLinkCount":noncandidate_confirmed,"unresolvedCandidateCount":unresolved,
        "failures":failures,"findingReview":review_status,
        "scope":"Checks candidate proof shape and digest-bound finding readback; runtime behavior and source execution are not verified."
    });
    if passed { Ok(report) } else { Err(check_failed_error(report)) }
}

fn record_candidate_decision_command(args: &[std::ffi::OsString]) -> Result<Value, CliError> {
    let strs:Vec<&str>=args.iter().filter_map(|a|a.to_str()).collect();
    if strs.len()<8 { return Err(usage_error()) }
    let (ledger_path,bundle_path,snapshot,object_id,source_id)=(Path::new(strs[1]),Path::new(strs[2]),strs[3],strs[4],strs[5]);
    let mut decision=None; let mut note=None; let mut i=6;
    while i+1<strs.len() {
        match strs[i] { "--decision"=>decision=Some(strs[i+1]), "--note"=>note=Some(strs[i+1]), _=>return Err(usage_error()) }
        i+=2;
    }
    if i != strs.len() { return Err(usage_error()) }
    let decision=decision.ok_or("missing --decision")?;
    if !matches!(decision,"confirmed"|"rejected") { return Err("--decision must be confirmed or rejected".into()) }
    if decision=="rejected" && note.is_none_or(|n|n.trim().is_empty()) { return Err("rejected decisions require a non-empty --note".into()) }
    let lock_path=ledger_path.with_extension("lock");
    let lock_file=fs::OpenOptions::new().write(true).create(true).truncate(false).open(&lock_path).map_err(write_failed)?;
    lock_file.try_lock().map_err(|error| {
        match error {
            fs::TryLockError::WouldBlock => cli_error("conflict","ledger is locked by another writer"),
            fs::TryLockError::Error(error) => CliError::from(error),
        }
    })?;
    let _lock_file=lock_file;
    let bytes=read_bundle_cli(bundle_path)?;
    let bundle:Value=serde_json::from_slice(&bytes)?;
    let version=bundle["versions"].as_array().into_iter().flatten().find(|v|v["id"].as_str()==Some(snapshot)).ok_or_else(||cli_error("snapshot_not_found","snapshot not found"))?;
    let edge=version["edges"].as_array().into_iter().flatten().find(|e|e["from"].as_str()==Some(object_id)&&e["to"].as_str()==Some(source_id)&&e["type"].as_str()==Some("calls")&&e.get("mappingCandidate").is_some()).ok_or_else(||io::Error::other("candidate edge not found"))?;
    let is_confirmed=edge["confirmation"]["state"].as_str()==Some("confirmed");
    if decision=="confirmed"&&!is_confirmed { return Err("candidate edge is not confirmed; run confirm before recording acceptance".into()) }
    if decision=="rejected"&&is_confirmed { return Err("confirmed candidate cannot be recorded as rejected".into()) }
    let mut ledger=if ledger_path.exists() { serde_json::from_slice::<Value>(&fs::read(ledger_path)?)? } else { serde_json::json!({"schemaVersion":1,"entries":[]}) };
    if ledger["schemaVersion"]!=serde_json::json!(1) { return Err("ledger schemaVersion must be 1".into()) }
    let entries=ledger["entries"].as_array_mut().ok_or("ledger entries must be an array")?;
    if entries.iter().any(|e|e["snapshotId"].as_str()==Some(snapshot)&&e["objectId"].as_str()==Some(object_id)&&e["sourceNodeId"].as_str()==Some(source_id)&&e["decision"].as_str()==Some(decision)&&e["bundleSha256"].as_str()==Some(sha256_hex(&bytes).as_str())) { return Err(cli_error("conflict","duplicate candidate decision")) }
    let now=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs();
    entries.push(serde_json::json!({"snapshotId":snapshot,"objectId":object_id,"sourceNodeId":source_id,"relation":"calls","decision":decision,"note":note,"bundleSha256":sha256_hex(&bytes),"recordedAtUnix":now}));
    let count=entries.len();
    write_file_atomic(ledger_path,serde_json::to_string_pretty(&ledger)?.as_bytes()).map_err(write_failed)?;
    Ok(serde_json::json!({"status":"recorded","decision":decision,"entryCount":count,"scope":"Ledger records reviewer judgment; it does not mutate or verify the candidate edge."}))
}

fn review_command(args: &[std::ffi::OsString]) -> Result<Value, CliError> {
    if args.len() != 3 && args.len() != 5 {
        return Err(usage_error());
    }
    let reproduction_path = if args.len() == 5 {
        if args[3] != "--reproduction" {
            return Err(usage_error());
        }
        Some(Path::new(&args[4]))
    } else {
        None
    };
    let bundle_path = Path::new(&args[1]);
    let bundle_bytes = read_bundle_cli(bundle_path)?;
    let bundle: Bundle = serde_json::from_slice(&bundle_bytes)?;
    let read_finding = |path: &Path| -> Result<(Vec<u8>, Option<String>), CliError> {
        let bytes = fs::read(path).map_err(|e| {
            input_unreadable(format!("could not read {}: {e}", path.display()))
        })?;
        let store_id = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .filter(|stem| stem.len() == 64 && stem.chars().all(|c| c.is_ascii_hexdigit()))
            .map(str::to_owned);
        Ok((bytes, store_id))
    };
    let finding_path = Path::new(&args[2]);
    let (bytes, expected_store_id) = read_finding(finding_path)?;
    let reproduction = reproduction_path.map(|path| match read_finding(path) {
        Ok((bytes, store_id)) => (bytes, store_id, false),
        Err(_) => (Vec::new(), None, true),
    });
    let reproduction_unreadable = reproduction
        .as_ref()
        .is_some_and(|(_, _, unreadable)| *unreadable);
    let reproduction_ref = reproduction
        .as_ref()
        .map(|(bytes, store_id, _)| (bytes.as_slice(), store_id.as_deref()));
    let mut report = review_with_comparison(
        &bundle,
        &bundle_bytes,
        &bytes,
        expected_store_id.as_deref(),
        reproduction_ref,
    )
    .map_err(|e| {
        let mut error = review_cli_error(e);
        error.message = format!("{}: {}", finding_path.display(), error.message);
        error
    })?;
    if reproduction_unreadable {
        report.later_reproduction = serde_json::json!({
            "status":"notComparable",
            "reason":"the later reproduction could not be read"
        });
    }
    Ok(serde_json::to_value(&report)?)
}

fn run_batch_command(args: &[std::ffi::OsString]) -> Result<CliSuccess, CliError> {
    let command = args.first().and_then(|arg| arg.to_str()).ok_or_else(usage_error)?;
    match command {
        "migrate" if args.len() == 3 => {
            let input_path = Path::new(&args[1]);
            let output_path = Path::new(&args[2]);
            let bytes = read_bundle_cli(input_path)?;
            let migrated = migrate_bundle_bytes(&bytes).map_err(migrate_cli_error)?;
            write_new_file(output_path, &migrated).map_err(|error| {
                if error.kind() == io::ErrorKind::AlreadyExists {
                    cli_error("conflict", format!("output bundle already exists: {}", output_path.display()))
                } else {
                    write_failed(error)
                }
            })?;
            Ok(cli_success("migrate", serde_json::json!({
                "status":"migrated",
                "inputPath":input_path.display().to_string(),
                "outputPath":output_path.display().to_string(),
                "fromVersion":"1",
                "toVersion":CURRENT_BUNDLE_SCHEMA_VERSION,
            }), Some(format!("Migrated bundle schemaVersion 1 -> {CURRENT_BUNDLE_SCHEMA_VERSION}"))))
        }
        "validate" => {
            let validate_args = parse_validate_args(args)?;
            let bytes = read_bundle_cli(&validate_args.bundle)?;
            let (bundle, assessment) = validate_bundle(&bytes).map_err(|error| invalid_bundle(format!("invalid bundle: {error}")))?;
            let source_resolution = source_resolution_report(
                &bundle,
                validate_args.source_root.as_deref(),
                validate_args.source_revision.as_deref(),
            )?;
            let result = serde_json::json!({
                "status":"valid",
                "schema":{
                    "inputVersion":assessment.input_version,
                    "compatibility":assessment.compatibility.as_str(),
                    "currentVersion":CURRENT_BUNDLE_SCHEMA_VERSION,
                },
                "sourceResolution":source_resolution,
            });
            let summary = if validate_args.source_root.is_none() { "Valid bundle".into() } else { format!(
                "Valid bundle structure. Source references: {} ({} resolved of {}).",
                result["sourceResolution"]["status"].as_str().unwrap_or("unknown"),
                result["sourceResolution"]["counts"]["resolved"],
                result["sourceResolution"]["counts"]["total"],
            ) };
            Ok(cli_success("validate", result, Some(summary)))
        }
        "inspect" if args.len() == 4 => {
            let version = args[2].to_str().ok_or("version id must be valid UTF-8")?;
            let object = args[3].to_str().ok_or("object id must be valid UTF-8")?;
            let bytes = read_bundle_cli(Path::new(&args[1]))?;
            let bundle: Value = serde_json::from_slice(&bytes)?;
            let result = inspect(&bundle, version, object).map_err(classified_operation_error)?;
            Ok(cli_success("inspect", serde_json::to_value(result)?, None))
        }
        "index" if args.len() == 3 || args.len() == 4 => {
            let snapshot = args[2].to_str().ok_or("snapshot id must be valid UTF-8")?;
            let query = args.get(3).map(|query| query.to_str().ok_or("query must be valid UTF-8")).transpose()?;
            let bundle: Bundle = serde_json::from_slice(&read_bundle_cli(Path::new(&args[1]))?)?;
            let result = project_index::search(&bundle, Some(snapshot), query).map_err(classified_operation_error)?;
            Ok(cli_success("index", serde_json::to_value(result)?, None))
        }
        "impact" if args.len() == 4 => {
            let snapshot = args[2].to_str().ok_or("snapshot id must be valid UTF-8")?;
            let object = args[3].to_str().ok_or("object id must be valid UTF-8")?;
            let bundle: Bundle = serde_json::from_slice(&read_bundle_cli(Path::new(&args[1]))?)?;
            let result = impact::trace(&bundle, Some(snapshot), Some(object)).map_err(classified_operation_error)?;
            Ok(cli_success("impact", serde_json::to_value(result)?, None))
        }
        "path" if args.len() == 5 || (args.len() == 7 && args[5] == "--max-hops") => {
            let max_hops = if let Some(limit) = args.get(6) {
                limit.to_str().and_then(|limit| limit.parse().ok())
                    .ok_or_else(|| classified_operation_error("invalid_query"))?
            } else { 1 };
            let snapshot = args[2].to_str().ok_or("snapshot id must be valid UTF-8")?;
            let from = args[3].to_str().ok_or("from id must be valid UTF-8")?;
            let to = args[4].to_str().ok_or("to id must be valid UTF-8")?;
            let bundle: Bundle = serde_json::from_slice(&read_bundle_cli(Path::new(&args[1]))?)?;
            let result = path_query::query(&bundle, snapshot, from, to, max_hops).map_err(classified_operation_error)?;
            Ok(cli_success("path", serde_json::to_value(result)?, None))
        }
        "review" => Ok(cli_success("review", review_command(args)?, None)),
        "check-mapping-proof" => Ok(cli_success("check-mapping-proof", check_mapping_proof_command(args)?, None)),
        "record-candidate-decision" => Ok(cli_success("record-candidate-decision", record_candidate_decision_command(args)?, None)),
        "confirm" => Ok(cli_success("confirm", confirm_command(args)?, None)),
        "import" => {
            let report = adapters::run(&args[1..]).map_err(import_cli_error)?;
            Ok(cli_success("import", serde_json::to_value(report)?, None))
        }
        "cache-candidate-model" if args.len() == 1 || args.len() == 3 => {
            let cache_dir = if args.len() == 1 {
                candidates::candidate_model_cache_root(None)
            } else if args.len() == 3 && args[1] == "--cache-dir" {
                candidates::candidate_model_cache_root(args[2].to_str())
            } else {
                return Err(usage_error());
            };
            let model_revision = candidates::download_candidate_model(&cache_dir).map_err(|error| {
                cli_error("unavailable", format!("could not cache candidate embedding model: {error}"))
            })?;
            Ok(cli_success("cache-candidate-model", serde_json::json!({
                "status":"cached",
                "model": candidates::CANDIDATE_MODEL,
                "modelRevision": model_revision,
                "cacheDir": cache_dir,
            }), None))
        }
        "map-candidates" => {
            if args.len() < 5 || !(args.len() - 5).is_multiple_of(2) { return Err(usage_error()) }
            let mut cache_dir = None;
            let mut top = 3usize;
            let mut out = None;
            let mut format = "bundle";
            let mut index = 5;
            while index < args.len() {
                let flag = args[index].to_str().ok_or("option must be valid UTF-8")?;
                let value = args.get(index + 1).and_then(|value| value.to_str()).ok_or("option value must be valid UTF-8")?;
                match flag {
                    "--cache-dir" => cache_dir = Some(value),
                    "--top" => top = value.parse::<usize>().map_err(|_| invalid_input("--top must be a decimal integer"))?,
                    "--out" => out = Some(value),
                    "--format" => format = value,
                    _ => return Err(usage_error()),
                }
                index += 2;
            }
            if top == 0 || top > 10 { return Err(invalid_input("--top must be between 1 and 10")) }
            if !matches!(format,"bundle"|"summary") { return Err(invalid_input("--format must be bundle or summary")) }
            if format=="summary" && out.is_none() { return Err(invalid_input("--format summary requires --out")) }
            let artifact_path = Path::new(&args[1]);
            let scan_path = Path::new(&args[3]);
            let artifact_snapshot = args[2].to_str().ok_or("artifact snapshot must be valid UTF-8")?;
            let scan_snapshot = args[4].to_str().ok_or("scan snapshot must be valid UTF-8")?;
            let artifact_bytes = read_bundle_cli(artifact_path)?;
            validate(&artifact_bytes).map_err(|error| invalid_bundle(format!("invalid artifact bundle: {error}")))?;
            let scan_bytes = read_bundle_cli(scan_path)?;
            validate(&scan_bytes).map_err(|error| invalid_bundle(format!("invalid scan bundle: {error}")))?;
            let mut artifact: Value = serde_json::from_slice(&artifact_bytes)?;
            let scan_bundle: Value = serde_json::from_slice(&scan_bytes)?;
            let artifacts = candidates::artifact_objects(&artifact, artifact_snapshot).map_err(classified_operation_error)?;
            let sources = candidates::source_symbols(&scan_bundle, scan_snapshot).map_err(classified_operation_error)?;
            let cache = candidates::candidate_model_cache_root(cache_dir);
            let mut embedder = candidates::fastembedder(&cache).map_err(|error| {
                cli_error("unavailable", format!("cached candidate model is unavailable; run `preview-provenance cache-candidate-model` first: {error}"))
            })?;
            let digest = candidates::canonical_input_digest(&artifacts, &sources);
            let ranked = candidates::rank_candidates(&mut embedder, &artifacts, &sources, top).map_err(classified_operation_error)?;
            let provenance = serde_json::json!({
                "extractor":"fastembed-rs",
                "extractorVersion":candidates::CANDIDATE_EXTRACTOR_VERSION,
                "model":candidates::CANDIDATE_MODEL,
                "modelRevision":embedder.model_revision,
                "inputDigest":digest,
                "ranker":candidates::CANDIDATE_RANKER,
                "rankerVersion":candidates::CANDIDATE_RANKER_VERSION,
            });
            let preexisting_candidates: BTreeSet<String>=artifact["versions"].as_array().into_iter().flatten()
                .filter(|v| v["id"].as_str()==Some(artifact_snapshot))
                .flat_map(|v| v["edges"].as_array().into_iter().flatten())
                .filter(|e| e.get("mappingCandidate").is_some())
                .map(candidate_edge_key)
                .collect();
            candidates::apply_candidate_edges(&mut artifact, artifact_snapshot, &scan_bundle, scan_snapshot, &ranked, &provenance).map_err(classified_operation_error)?;
            let output = serde_json::to_vec_pretty(&artifact)?;
            validate(&output).map_err(|error| operation_failed(format!("candidate mapping produced an invalid draft: {error}")))?;
            let result = if let Some(out_path)=out {
                for input in [artifact_path,scan_path] {
                    if same_file(input,Path::new(out_path)) { return Err(cli_error("conflict","--out must not overwrite an input bundle")) }
                }
                write_file_atomic(Path::new(out_path),&output).map_err(write_failed)?;
                if format=="summary" {
                    candidate_summary(&artifact,artifact_snapshot,scan_snapshot,out_path,&provenance,&preexisting_candidates)
                } else {
                    serde_json::json!({"status":"drafted","outputPath":out_path})
                }
            } else {
                artifact
            };
            Ok(cli_success("map-candidates", result, None))
        }
        "scan" if args.len() == 2 || args.len() == 3 || args.len() == 5 => {
            let root = PathBuf::from(&args[1]);
            let into = if args.len() == 5 {
                if args[3].to_str() != Some("--into") {
                    return Err(usage_error());
                }
                Some(PathBuf::from(&args[4]))
            } else {
                None
            };
            let snapshot = if args.len() >= 3 {
                args[2].to_str().ok_or_else(|| invalid_input("snapshot id must be valid UTF-8"))?
            } else {
                "scan"
            };
            let (scanned, warnings) = scan::scan_with_warnings(&root, snapshot).map_err(classified_operation_error)?;
            let (result, warnings) = if let Some(path) = into.as_deref() {
                let bytes = read_bundle_cli(path)?;
                validate(&bytes).map_err(|error| invalid_bundle(format!("invalid project bundle: {error}")))?;
                let mut bundle: Value = serde_json::from_slice(&bytes).map_err(|error| invalid_bundle(error.to_string()))?;
                let report = scan::append_scanned_snapshot(&mut bundle, &scanned).map_err(|error| {
                    if error.starts_with("conflict:") {
                        cli_error("conflict", error.trim_start_matches("conflict: ").to_string())
                    } else {
                        classified_operation_error(error)
                    }
                })?;
                let written = serde_json::to_vec_pretty(&bundle)?;
                validate(&written).map_err(|error| operation_failed(format!("iterated bundle is invalid: {error}")))?;
                write_file_atomic(path, &written).map_err(write_failed)?;
                (serde_json::json!({
                    "status": "appended",
                    "outputPath": path.display().to_string(),
                    "snapshot": snapshot,
                    "previousSnapshot": report.previous_snapshot,
                    "carriedConfirmed": report.carried_confirmed,
                    "freshEdges": report.fresh_edges,
                }), warnings)
            } else {
                (scanned, warnings)
            };
            let mut output = cli_success("scan", result, None);
            output.warnings = warnings;
            Ok(output)
        }
        "sync" if args.len() == 3 || args.len() == 4 => {
            let root = PathBuf::from(&args[1]);
            let bundle_path = PathBuf::from(&args[2]);
            let existing = if bundle_path.is_file() {
                let bytes = read_bundle_cli(&bundle_path)?;
                validate(&bytes).map_err(|error| invalid_bundle(format!("invalid project bundle: {error}")))?;
                Some(serde_json::from_slice(&bytes).map_err(|error| invalid_bundle(error.to_string()))?)
            } else if bundle_path.exists() {
                return Err(cli_error("invalidInput", "project bundle path must be a file"));
            } else {
                None
            };
            let generated = format!(
                "scan-{}",
                existing
                    .as_ref()
                    .and_then(|bundle: &Value| bundle["versions"].as_array())
                    .map(|versions| versions.len())
                    .unwrap_or(0)
                    + 1
            );
            let snapshot = if args.len() == 4 {
                args[3].to_str().ok_or_else(|| invalid_input("snapshot id must be valid UTF-8"))?
            } else {
                generated.as_str()
            };
            let (scanned, warnings) = scan::scan_with_warnings(&root, snapshot).map_err(classified_operation_error)?;
            let (bundle, report) = scan::project_sync(existing, &scanned).map_err(|error| {
                if error.starts_with("conflict:") {
                    cli_error("conflict", error.trim_start_matches("conflict: ").to_string())
                } else {
                    classified_operation_error(error)
                }
            })?;
            let written = serde_json::to_vec_pretty(&bundle)?;
            validate(&written).map_err(|error| operation_failed(format!("synced bundle is invalid: {error}")))?;
            if let Some(parent) = bundle_path.parent() {
                if !parent.as_os_str().is_empty() {
                    fs::create_dir_all(parent).map_err(write_failed)?;
                }
            }
            write_file_atomic(&bundle_path, &written).map_err(write_failed)?;
            let edge = |item: &(String, String, String)| serde_json::json!({"from": item.0, "to": item.1, "type": item.2});
            let mut output = cli_success("sync", serde_json::json!({
                "status": report.status,
                "outputPath": bundle_path.display().to_string(),
                "snapshot": report.snapshot,
                "previousSnapshot": report.previous_snapshot,
                "addedNodes": report.added_nodes,
                "removedNodes": report.removed_nodes,
                "addedEdges": report.added_edges.iter().map(edge).collect::<Vec<_>>(),
                "removedEdges": report.removed_edges.iter().map(edge).collect::<Vec<_>>(),
                "carriedConfirmed": report.carried_confirmed,
                "freshEdges": report.fresh_edges,
                "limits": "Inferred edges are not confirmed. Removed objects stay in the previous snapshot.",
            }), None);
            output.warnings = warnings;
            Ok(output)
        }
        "pack" if args.len() == 3 => {
            let bundle_path = PathBuf::from(&args[1]);
            let output_dir = PathBuf::from(&args[2]);
            let bytes = read_bundle_cli(&bundle_path)?;
            validate(&bytes).map_err(|error| invalid_bundle(format!("invalid project bundle: {error}")))?;
            let bundle: Value = serde_json::from_slice(&bytes).map_err(|error| invalid_bundle(error.to_string()))?;
            let packet = scan::agent_packet(&bundle).map_err(classified_operation_error)?;
            fs::create_dir_all(&output_dir).map_err(write_failed)?;
            let bundle_out = output_dir.join("bundle.json");
            let packet_out = output_dir.join("agent-packet.json");
            if same_file(&bundle_path, &bundle_out) {
                return Err(cli_error("conflict", "pack output must not overwrite the input bundle"));
            }
            write_file_atomic(&bundle_out, &bytes).map_err(write_failed)?;
            let packet_bytes = serde_json::to_vec_pretty(&packet)?;
            write_file_atomic(&packet_out, &packet_bytes).map_err(write_failed)?;
            Ok(cli_success("pack", serde_json::json!({
                "status": "packed",
                "outputPath": output_dir.display().to_string(),
                "latestSnapshot": packet["latestSnapshot"],
                "limits": packet["limits"],
            }), None))
        }
        _ => Err(usage_error()),
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let raw_args: Vec<_> = env::args_os().skip(1).collect();
    let (format, args) = match parse_output_format(&raw_args) {
        Ok(parsed) => parsed,
        Err(error) => {
            print_cli_error("cli", &error, &[], CliOutputFormat::Envelope);
            std::process::exit(2);
        }
    };
    let command = args.first().and_then(|arg| arg.to_str());

    if matches!(command, Some("-h" | "--help")) && args.len() == 1 {
        let output = cli_success(
            "help",
            serde_json::json!({"usage": USAGE}),
            Some(USAGE.to_string()),
        );
        print_cli_success(&output, format);
        return Ok(());
    }

    let serve_target = match (command, args.as_slice()) {
        (Some("serve"), [_]) | (None, []) => Some((assets::demo_bundle_path(), "assembly-demo", None)),
        (Some("serve"), [_, path]) => {
            let path = PathBuf::from(path);
            Some((path.clone(), "read-only", Some(path)))
        }
        (Some(command), _) if command.starts_with('-') => None,
        (Some("validate" | "migrate" | "inspect" | "index" | "impact" | "path" | "review" | "import" | "scan" | "sync" | "pack" | "cache-candidate-model" | "map-candidates" | "check-mapping-proof" | "record-candidate-decision" | "confirm"), _) => None,
        (Some(_), [_]) => args.first().map(|path| {
            let path = PathBuf::from(path);
            (path.clone(), "read-only", Some(path))
        }),
        _ => None,
    };

    if let Some((path, mode, writable_path)) = serve_target {
        let bytes = match read_bundle_cli(&path) {
            Ok(bytes) => bytes,
            Err(error) => {
                print_cli_error("serve", &error, &[], format);
                std::process::exit(1);
            }
        };
        if let Err(error) = serve(bytes, mode, writable_path, format).await {
            print_cli_error("serve", &error, &[], format);
            std::process::exit(1);
        }
        return Ok(());
    }

    let command_name = command.unwrap_or("cli");
    match run_batch_command(&args) {
        Ok(output) => print_cli_success(&output, format),
        Err(error) => {
            print_cli_error(command_name, &error, &[], format);
            std::process::exit(if error.code == "invalid_usage" { 2 } else { 1 });
        }
    }
    Ok(())
}

// The finding store is the workbench's own local memory: saving archives
// the exact original bundle bytes beside the finding so a later reviewer
// can reopen the original object in the original bytes after a restart.
// Nothing here writes anywhere but the store root.
/// Everything this server exposes is local-review data; a browser tricked
/// into reaching it through DNS rebinding must not read it. Only loopback
/// hostnames are served.
async fn loopback_host_guard(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let host = request
        .headers()
        .get(axum::http::header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("");
    if matches!(host, "localhost" | "127.0.0.1" | "[::1]") || host.is_empty() {
        next.run(request).await
    } else {
        (
            axum::http::StatusCode::FORBIDDEN,
            "this workbench only serves loopback clients",
        )
            .into_response()
    }
}

fn save_bundle_source(
    state: &ServerState,
    root: &Path,
    bound_digest: Option<String>,
) -> Result<(String, Vec<u8>), findings::VerifiedArchive> {
    match bound_digest {
        Some(bound) if !bound.eq_ignore_ascii_case(&state.read_live().sha256) => {
            let normalized = bound.to_ascii_lowercase();
            findings::verified_archive(root, &normalized, sha256_hex)
                .map(|bytes| (normalized, bytes))
        }
        _ => {
            let live = state.read_live();
            Ok((live.sha256.clone(), live.bytes.to_vec()))
        }
    }
}

fn confirm_loaded_edge(bytes: &[u8], snapshot: &str, from: &str, to: &str, relation: &str) -> Result<Vec<u8>, String> {
    let mut bundle: Value = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    let changed = confirm::confirm_edges(&mut bundle, snapshot, Some(from), Some(to), Some(relation), false)?;
    if changed != 1 {
        return Err(format!("no unconfirmed edge {from} -{relation}-> {to} in snapshot {snapshot}"));
    }
    let written = serde_json::to_vec_pretty(&bundle).map_err(|error| error.to_string())?;
    validate(&written)?;
    Ok(written)
}

async fn confirm_edge(State(state): State<ServerState>, headers: axum::http::HeaderMap, body: Bytes) -> impl IntoResponse {
    let json_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/json"));
    if !json_type {
        return (
            axum::http::StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "edge confirmation must be posted as application/json".to_string(),
        )
            .into_response();
    }
    let request: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                serde_json::json!({"status":"rejected","error":"confirmation body must be an object"}).to_string(),
            )
                .into_response();
        }
    };
    let field = |name: &str| request.get(name).and_then(Value::as_str).filter(|value| !value.is_empty()).map(str::to_string);
    let (Some(snapshot), Some(from), Some(to), Some(relation)) = (field("snapshot"), field("from"), field("to"), field("type")) else {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            serde_json::json!({"status":"rejected","error":"snapshot, from, to, and type are required"}).to_string(),
        )
            .into_response();
    };
    let (path, previous, bytes) = {
        let live = state.read_live();
        let Some(path) = live.path.clone() else {
            return (
                axum::http::StatusCode::FORBIDDEN,
                serde_json::json!({"status":"rejected","error":"the built-in demo bundle cannot be confirmed from the browser"}).to_string(),
            )
                .into_response();
        };
        (path, live.sha256.clone(), live.bytes.to_vec())
    };
    let written = match confirm_loaded_edge(&bytes, &snapshot, &from, &to, &relation) {
        Ok(written) => written,
        Err(error) => {
            return (
                axum::http::StatusCode::CONFLICT,
                serde_json::json!({"status":"rejected","error":error}).to_string(),
            )
                .into_response();
        }
    };
    if let Err(error) = write_file_atomic(&path, &written) {
        return (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            serde_json::json!({"status":"rejected","error":error.to_string()}).to_string(),
        )
            .into_response();
    }
    let sha256 = sha256_hex(&written);
    {
        let mut live = state.read_live();
        if live.sha256 != previous {
            return (
                axum::http::StatusCode::CONFLICT,
                serde_json::json!({"status":"rejected","error":"the served bundle changed while this link was being confirmed"}).to_string(),
            )
                .into_response();
        }
        live.bundle = Arc::new(serde_json::from_slice(&written).expect("confirmed bundle was validated"));
        live.bytes = Bytes::from(written);
        live.sha256 = sha256.clone();
    }
    (
        axum::http::StatusCode::OK,
        serde_json::json!({
            "status": "confirmed",
            "snapshot": snapshot,
            "from": from,
            "to": to,
            "type": relation,
            "edgesConfirmed": 1,
            "previousSha256": previous,
            "bundleSha256": sha256,
            "scope": "One edge was confirmed in the served file. The inferred origin is unchanged. A finding saved earlier stays bound to the bytes it was exported against.",
        })
        .to_string(),
    )
        .into_response()
}

fn board_file(state: &ServerState, store_root: &Path, digest: &str) -> Result<PathBuf, BundleSelectionError> {
    // Require a known live bundle or a byte-verified archived original.
    // Never fall back to the legacy unscoped board.json (left untouched).
    select_bundle(state, store_root, Some(digest))?;
    Ok(store_root.join("boards").join(format!("{}.json", digest.to_ascii_lowercase())))
}

fn validate_board(body: &[u8]) -> Result<String, String> {
    let value: Value = serde_json::from_slice(body).map_err(|error| format!("board notes are not JSON: {error}"))?;
    if value.get("schemaVersion").and_then(|v| v.as_u64()) != Some(1) {
        return Err("board schemaVersion must be 1".into());
    }
    let notes = value.get("notes").and_then(|v| v.as_array()).ok_or("board notes must be an array")?;
    if notes.len() > 200 {
        return Err("board notes are limited to 200".into());
    }
    for note in notes {
        let text = note.get("text").and_then(|v| v.as_str()).unwrap_or("");
        if text.chars().count() > 280 {
            return Err("a board note is limited to 280 characters".into());
        }
        let status = note.get("status").and_then(|v| v.as_str()).unwrap_or("open");
        if status != "open" && status != "handled" {
            return Err("a board note status must be open or handled".into());
        }
        if note.get("confirmsEdge").and_then(|v| v.as_bool()) == Some(true) {
            return Err("a board note cannot confirm a code link".into());
        }
        for key in ["snapshotId", "objectId"] {
            let id = note.get(key).and_then(|v| v.as_str()).unwrap_or("");
            if id.is_empty() || id.chars().count() > 128 {
                return Err(format!("board note {key} must contain 1 to 128 characters"));
            }
        }
    }
    serde_json::to_string_pretty(&value).map_err(|error| error.to_string())
}

async fn get_board(State(state): State<ServerState>, AxumPath(digest): AxumPath<String>) -> Response {
    let path = match board_file(&state, &findings::store_root(), &digest) {
        Ok(path) => path,
        Err(error) => return bundle_selection_response(error),
    };
    match read_board(&path) {
        Ok(bytes) => board_response(bytes),
        Err(error) => board_io_error(error),
    }
}

// Accessed only from the explicit local recovery UI. The old file stays
// unscoped and read-only; knowing a digest never implies ownership of a note.
async fn get_legacy_board(State(state): State<ServerState>, AxumPath(digest): AxumPath<String>) -> Response {
    let root = findings::store_root();
    if let Err(error) = board_file(&state, &root, &digest) {
        return bundle_selection_response(error);
    }
    let mut bytes = Vec::new();
    let result = match fs::File::open(root.join("board.json")) {
        Ok(file) => file.take(512 * 1024 + 1).read_to_end(&mut bytes),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return board_response(read_board_empty()),
        Err(error) => return board_io_error(error),
    };
    if let Err(error) = result {
        return board_io_error(error);
    }
    if bytes.len() > 512 * 1024 {
        return (axum::http::StatusCode::UNPROCESSABLE_ENTITY, "legacy board exceeds 512 KiB").into_response();
    }
    match validate_board(&bytes) {
        Ok(pretty) => board_response(pretty.into_bytes()),
        Err(error) => (axum::http::StatusCode::UNPROCESSABLE_ENTITY, error).into_response(),
    }
}

fn read_board_empty() -> Vec<u8> {
    br#"{"schemaVersion":1,"notes":[]}"#.to_vec()
}

fn read_board(path: &Path) -> io::Result<Vec<u8>> {
    match fs::read(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            Ok(read_board_empty())
        }
        other => other,
    }
}

fn board_etag(bytes: &[u8]) -> String {
    format!("\"{}\"", sha256_hex(bytes))
}

fn board_response(bytes: Vec<u8>) -> Response {
    (axum::http::StatusCode::OK, [
        (CONTENT_TYPE, "application/json".to_string()),
        (axum::http::header::ETAG, board_etag(&bytes)),
        (axum::http::header::CACHE_CONTROL, "no-store".to_string()),
    ], bytes).into_response()
}

fn board_io_error(error: io::Error) -> Response {
    (axum::http::StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
}

async fn put_board(
    State(state): State<ServerState>,
    AxumPath(digest): AxumPath<String>,
    headers: axum::http::HeaderMap,
    body: Bytes,
) -> Response {
    let json_type = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.starts_with("application/json"))
        .unwrap_or(false);
    if !json_type {
        return (
            axum::http::StatusCode::UNSUPPORTED_MEDIA_TYPE,
            [(CONTENT_TYPE, "text/plain; charset=utf-8")],
            b"board notes must be sent as application/json".to_vec(),
        ).into_response();
    }
    let path = match board_file(&state, &findings::store_root(), &digest) {
        Ok(path) => path,
        Err(error) => return bundle_selection_response(error),
    };
    let Some(expected) = headers.get(axum::http::header::IF_MATCH).and_then(|value| value.to_str().ok()) else {
        return (axum::http::StatusCode::PRECONDITION_REQUIRED, "board writes require the version from GET").into_response();
    };
    let expected = expected.to_owned();
    let pretty = match validate_board(&body) {
        Ok(pretty) => pretty.into_bytes(),
        Err(error) => return (axum::http::StatusCode::UNPROCESSABLE_ENTITY, error).into_response(),
    };
    // Lock a separate, stable file since the board is atomically replaced. A
    // second local server using the same store must observe the same lock.
    match tokio::task::spawn_blocking(move || -> io::Result<Response> {
        fs::create_dir_all(path.parent().expect("scoped board has a parent"))?;
        let lock = fs::OpenOptions::new().read(true).write(true).create(true)
            .truncate(false).open(path.with_extension("lock"))?;
        lock.lock()?;
        let current = read_board(&path)?;
        if expected != board_etag(&current) {
            return Ok((axum::http::StatusCode::PRECONDITION_FAILED, "board changed; read again before saving").into_response());
        }
        write_file_atomic(&path, &pretty)?;
        Ok(board_response(pretty))
    }).await {
        Ok(Ok(response)) => response,
        Ok(Err(error)) => board_io_error(error),
        Err(error) => (axum::http::StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

async fn save_finding(
    State(state): State<ServerState>,
    headers: axum::http::HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    // Requiring a JSON content type is also the cross-site write barrier:
    // a browser cannot send one cross-origin without a preflight this server
    // never answers.
    let json_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.starts_with("application/json"))
        .unwrap_or(false);
    if !json_type {
        return (
            axum::http::StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "findings must be posted as application/json".to_string(),
        )
            .into_response();
    }
    let root = findings::store_root();
    if let Err(error) = validate_finding_for_save(&body) {
        return (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            serde_json::to_string_pretty(&serde_json::json!({
                "status": "rejected",
                "error": error,
            }))
            .unwrap(),
        )
            .into_response();
    }
    let bound_digest = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|finding| {
            finding["anchor"]["bundleSha256"]
                .as_str()
                .map(str::to_string)
        });
    let (bundle_digest, bundle_bytes) = match save_bundle_source(&state, &root, bound_digest) {
        Ok(selected) => selected,
        Err(error) => {
            let error = match error {
                findings::VerifiedArchive::Missing => {
                    "finding is bound to original bundle bytes that are not archived".to_string()
                }
                findings::VerifiedArchive::DigestMismatch => {
                    "archived original bundle bytes do not match their digest".to_string()
                }
                findings::VerifiedArchive::Unreadable(error) => {
                    format!("archived original bundle exists but cannot be read: {error}")
                }
            };
            return (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                serde_json::to_string_pretty(&serde_json::json!({
                    "status": "rejected",
                    "error": error,
                }))
                .unwrap(),
            )
                .into_response();
        }
    };
    match findings::save_finding(&root, &body, &bundle_digest, &bundle_bytes, sha256_hex) {
        Ok(id) => (
            axum::http::StatusCode::OK,
            serde_json::to_string_pretty(&serde_json::json!({
                "status": "saved",
                "findingId": id,
                "bundleDigest": bundle_digest,
                "scope": "Saved locally with the exact original bundle bytes. Persistence is not verification of the finding's claims.",
            })).unwrap(),
        )
            .into_response(),
        Err(error) => (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            serde_json::to_string_pretty(&serde_json::json!({
                "status": "rejected",
                "error": error,
            })).unwrap(),
        )
            .into_response(),
    }
}

async fn list_findings() -> impl IntoResponse {
    let root = findings::store_root();
    match findings::list_findings(&root) {
        Ok(list) => serde_json::to_string_pretty(&serde_json::json!({
            "findings": list,
        }))
        .unwrap()
        .into_response(),
        Err(error) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            serde_json::to_string_pretty(&serde_json::json!({
                "status": "unreadable",
                "error": error,
            }))
            .unwrap(),
        )
            .into_response(),
    }
}

fn finding_archive_digest(root: &Path, id: &str) -> Result<String, findings::LoadError> {
    Ok(findings::read_finding(root, id, sha256_hex)?.bundle_digest)
}

#[cfg(test)]
fn finding_detail_value(root: &Path, id: &str) -> Result<Value, findings::LoadError> {
    finding_detail_value_with_reproduction(root, id, None)
}

fn finding_detail_value_with_reproduction(
    root: &Path,
    id: &str,
    reproduction_id: Option<&str>,
) -> Result<Value, findings::LoadError> {
    let readback = findings::read_finding(root, id, sha256_hex)?;
    match readback.integrity {
        findings::FindingIntegrity::Rehashed if readback.finding_bytes.is_none() => {
            return Err(findings::LoadError::Corrupt(
                "verified finding readback lost its submitted bytes".into(),
            ));
        }
        findings::FindingIntegrity::LegacyUnrehashable if readback.finding_bytes.is_some() => {
            return Err(findings::LoadError::Corrupt(
                "legacy finding readback invented submitted bytes".into(),
            ));
        }
        _ => {}
    }
    let digest = readback.bundle_digest.clone();
    let finding_for_evidence: Finding = if let Some(bytes) = &readback.finding_bytes {
        decode_finding(bytes).map_err(|_| {
            findings::LoadError::Corrupt("verified finding bytes do not match the finding schema".into())
        })?
    } else {
        decode_finding(&serde_json::to_vec(&readback.finding).map_err(|_| {
            findings::LoadError::Corrupt("legacy finding does not match the finding schema".into())
        })?)
        .map_err(|_| {
            findings::LoadError::Corrupt("legacy finding does not match the finding schema".into())
        })?
    };
    let runtime = runtime_evidence(&finding_for_evidence).map_err(|error| {
        findings::LoadError::Corrupt(format!("stored finding receipt is invalid: {error}"))
    })?;
    let later = if let Some(reproduction_id) = reproduction_id {
        if reproduction_id.len() != 64
            || !reproduction_id.chars().all(|c| c.is_ascii_hexdigit())
        {
            serde_json::json!({"status":"notComparable","reason":"the later reproduction ID is not a sha256 hex digest"})
        } else {
            match findings::read_finding(root, reproduction_id, sha256_hex) {
                Ok(reproduction_readback) => {
                    let bytes = reproduction_readback.finding_bytes.clone().unwrap_or_else(|| {
                        serde_json::to_vec(&reproduction_readback.envelope).unwrap()
                    });
                    compare_later_reproduction(
                        &finding_for_evidence,
                        Some((&bytes, Some(reproduction_id))),
                    )
                }
                Err(_) => serde_json::json!({"status":"notComparable","reason":"the later reproduction could not be read"}),
            }
        }
    } else {
        serde_json::json!({"status":"notSupplied"})
    };
    let mut value = readback.envelope;
    value["finding"] = readback.finding;
    value["meta"] = readback.meta;
    let archive_verified = findings::verified_archive(root, &digest, sha256_hex).is_ok();
    value["meta"]["originalBundleAvailable"] = serde_json::json!(archive_verified);
    value["findingIntegrity"] = serde_json::json!(readback.integrity.as_str());
    let bundle_verified = finding_for_evidence.anchor.bundle_sha256.is_some() && archive_verified;
    value["bundleVerification"] = serde_json::json!(if bundle_verified { "verified" } else { "legacyUnverified" });
    value["runtimeEvidence"] = runtime;
    value["laterReproduction"] = later;
    Ok(value)
}

async fn get_finding(
    axum::extract::Path(id): axum::extract::Path<String>,
    axum::extract::Query(query): axum::extract::Query<HashMap<String, String>>,
) -> impl IntoResponse {
    if !id.chars().all(|c| c.is_ascii_hexdigit()) || id.len() != 64 {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "finding id must be a sha256 hex digest".to_string(),
        )
            .into_response();
    }
    let root = findings::store_root();
    match finding_detail_value_with_reproduction(&root, &id, query.get("reproduction").map(String::as_str)) {
        Ok(value) => serde_json::to_string_pretty(&value)
            .unwrap()
            .into_response(),
        Err(findings::LoadError::NotFound) => (
            axum::http::StatusCode::NOT_FOUND,
            "finding not found".to_string(),
        )
            .into_response(),
        Err(findings::LoadError::Corrupt(error)) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            format!("stored finding exists but cannot be read: {error}"),
        )
            .into_response(),
    }
}

/// Serve the archived original bundle bytes for a finding — reopening the
/// original object requires the original bundle, not whichever one happens
/// to be loaded now.
async fn get_finding_bundle(
    axum::extract::Path(id): axum::extract::Path<String>,
) -> impl IntoResponse {
    if !id.chars().all(|c| c.is_ascii_hexdigit()) || id.len() != 64 {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            "finding id must be a sha256 hex digest".to_string(),
        )
            .into_response();
    }
    let root = findings::store_root();
    let digest = match finding_archive_digest(&root, &id) {
        Ok(digest) => digest,
        Err(findings::LoadError::NotFound) => {
            return (
                axum::http::StatusCode::NOT_FOUND,
                "finding not found".to_string(),
            )
                .into_response();
        }
        Err(findings::LoadError::Corrupt(error)) => {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                format!("stored finding exists but cannot be read: {error}"),
            )
                .into_response();
        }
    };
    match findings::verified_archive(&root, &digest, sha256_hex) {
        Ok(bytes) => (
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            bytes,
        )
            .into_response(),
        Err(findings::VerifiedArchive::Missing) => (
            axum::http::StatusCode::NOT_FOUND,
            "the original bundle bytes are not archived for this finding".to_string(),
        )
            .into_response(),
        Err(findings::VerifiedArchive::DigestMismatch) => (
            axum::http::StatusCode::CONFLICT,
            "archived bundle bytes do not match their digest; the archive is not trustworthy"
                .to_string(),
        )
            .into_response(),
        Err(findings::VerifiedArchive::Unreadable(error)) => (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            format!("archived bundle exists but cannot be read: {error}"),
        )
            .into_response(),
    }
}

async fn serve(
    bytes: Vec<u8>,
    mode: &'static str,
    source_path: Option<PathBuf>,
    output_format: CliOutputFormat,
) -> Result<(), CliError> {
    let web_dist = assets::web_dist_dir()
        .map_err(|message| cli_error("assets_unavailable", message))?;
    let startup_sha256 = sha256_hex(&bytes);
    let app = Router::new()
        .route("/api/bundle", get(get_bundle))
        .route("/api/project-index", get(project_index::get_index))
        .route("/api/impact", get(impact::get_impact))
        .route("/api/path", get(path_query::get_path))
        .route("/api/findings", get(list_findings).post(save_finding))
        .route("/api/board/{digest}", get(get_board).put(put_board))
        .route("/api/board/{digest}/legacy", get(get_legacy_board))
        .route("/api/confirm-edge", post(confirm_edge))
        .route("/api/findings/{id}", get(get_finding))
        .route("/api/findings/{id}/bundle", get(get_finding_bundle))
        .fallback_service(ServeDir::new(web_dist))
        .layer(axum::middleware::from_fn(loopback_host_guard))
        .with_state(ServerState::new(bytes, mode, source_path));
    let port = env::var("PORT").unwrap_or_else(|_| "3000".into()).parse().map_err(|_| invalid_input("PORT must be a decimal port number"))?;
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))).await.map_err(|error| cli_error("unavailable", format!("could not bind preview listener: {error}")))?;
    let url = format!("http://{}", listener.local_addr().map_err(operation_failed)?);
    match output_format {
        CliOutputFormat::Legacy => println!("Preview available at {url}"),
        CliOutputFormat::Envelope => print_json(&serde_json::json!({
            "schemaVersion": 1,
            "status": "success",
            "command": "serve",
            "result": {
                "status": "listening",
                "url": url,
                "mode": mode,
                "bundleSha256": startup_sha256,
            },
        })),
    }
    axum::serve(listener, app).await.map_err(operation_failed)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        cli_success, ensure_migrated_size_readable, envelope_error, envelope_success, inspect, migrate_bundle_bytes, parse_output_format, read_bundle, review, write_new_file,
        review_with_reproduction, select_bundle, sha256_hex, validate, BundleSelectionError, CliOutputFormat,
        ReviewError, SchemaCompatibility, MAX_BUNDLE_BYTES,
    };

    #[test]
    fn cli_envelope_success_shape_includes_result_and_warnings() {
        let mut output = cli_success(
            "scan",
            serde_json::json!({"schemaVersion":1,"versions":[]}),
            None,
        );
        output.warnings.push("scan: skipped bad.ts".into());
        let envelope = envelope_success(&output);
        assert_eq!(envelope["schemaVersion"], 1);
        assert_eq!(envelope["status"], "success");
        assert_eq!(envelope["command"], "scan");
        assert_eq!(envelope["result"]["schemaVersion"], 1);
        assert_eq!(envelope["warnings"][0], "scan: skipped bad.ts");
        assert!(envelope.get("error").is_none());
    }

    #[test]
    fn cli_envelope_error_shape_omits_result_and_carries_details() {
        let error = super::CliError {
            code: "bundle_digest_mismatch",
            message: "finding was exported against a different bundle".into(),
            details: Some(serde_json::json!({"expected":"a","actual":"b"})),
        };
        let envelope = envelope_error("review", &error, &[]);
        assert_eq!(envelope["schemaVersion"], 1);
        assert_eq!(envelope["status"], "error");
        assert_eq!(envelope["command"], "review");
        assert_eq!(envelope["error"]["code"], "bundle_digest_mismatch");
        assert_eq!(envelope["error"]["details"]["expected"], "a");
        assert!(envelope.get("result").is_none());
        assert!(envelope.get("warnings").is_none());
    }

    #[test]
    fn cli_error_mapping_preserves_review_failure_codes() {
        let invalid = super::review_cli_error(ReviewError::InvalidFinding("bad".into()));
        assert_eq!(invalid.code, "invalid_finding");
        let missing = super::review_cli_error(ReviewError::AnchorNotFound("missing".into()));
        assert_eq!(missing.code, "anchor_not_found");
        let mismatch = super::review_cli_error(ReviewError::BundleMismatch { expected: "a".into(), actual: "b".into() });
        assert_eq!(mismatch.code, "bundle_digest_mismatch");
    }

    #[test]
    fn cli_error_mapping_preserves_failed_proof_report() {
        let report = serde_json::json!({"schemaVersion":1,"status":"failed","failures":["zeroConfirmedCandidateSourceEdges"]});
        let error = super::check_failed_error(report);
        assert_eq!(error.code, "check_failed");
        assert_eq!(error.details.as_ref().unwrap()["report"]["status"], "failed");
    }

    #[test]
    fn cli_output_format_parse_accepts_only_leading_known_format() {
        let args = ["--output-format", "legacy", "validate", "bundle.json"]
            .into_iter().map(std::ffi::OsString::from).collect::<Vec<_>>();
        let (format, rest) = parse_output_format(&args).unwrap();
        assert_eq!(format, CliOutputFormat::Legacy);
        assert_eq!(rest, vec![std::ffi::OsString::from("validate"), std::ffi::OsString::from("bundle.json")]);

        for args in [
            vec!["--output-format", "json", "validate"],
            vec!["validate", "--output-format", "legacy"],
        ] {
            let args = args.into_iter().map(std::ffi::OsString::from).collect::<Vec<_>>();
            assert_eq!(parse_output_format(&args).unwrap_err().code, "invalid_usage");
        }
    }

    #[test]
    fn validates_display_text_and_finding_anchor_ids() {
        let mut bundle = serde_json::json!({
            "schemaVersion": 1,
            "versions": [{"id": "v", "label": "Version", "nodes": [
                {"id": "n", "label": "Node", "kind": "evidence", "description": "Text", "content": null}
            ], "edges": []}]
        });
        let valid =
            |value: &serde_json::Value| validate(&serde_json::to_vec(value).unwrap()).is_ok();
        assert!(valid(&bundle));
        for field in ["description", "content"] {
            let mut bad = bundle.clone();
            bad["versions"][0]["nodes"][0][field] = serde_json::json!(42);
            assert!(!valid(&bad), "{field}");
        }
        for path in ["/versions/0/id", "/versions/0/nodes/0/id"] {
            *bundle.pointer_mut(path).unwrap() = "界".repeat(128).into();
            assert!(valid(&bundle), "128-character {path}");
            *bundle.pointer_mut(path).unwrap() = "界".repeat(129).into();
            assert!(!valid(&bundle), "129-character {path}");
            *bundle.pointer_mut(path).unwrap() = "id".into();
        }
    }

    #[test]
    fn review_includes_only_a_valid_context_label_and_keeps_original_object_label() {
        let finding = serde_json::json!({
            "schemaVersion":1,"anchor":{"snapshotId":"v","objectId":"obj"},
            "title":"Check","reproduction":"Open","expected":"A","actual":"B"
        });
        for (candidate, expected) in [
            (
                serde_json::json!("  Settings / Account  "),
                Some("Settings / Account"),
            ),
            (serde_json::json!(null), None),
            (serde_json::json!({"secret":"do not expose"}), None),
            (serde_json::json!("hidden\nline"), None),
            (serde_json::json!("\u{754c}".repeat(121)), None),
            (serde_json::json!("  "), None),
        ] {
            let data = serde_json::json!({"schemaVersion":1,"versions":[{
                "id":"v","label":"T","nodes":[{
                    "id":"obj","label":"Save","kind":"target",
                    "contextLabel":candidate,"source":"secret source","content":"secret content"
                }],"edges":[]
            }]});
            let bytes = serde_json::to_vec(&data).unwrap();
            validate(&bytes).unwrap();
            let bundle = serde_json::from_slice(&bytes).unwrap();
            let report = serde_json::to_value(
                review(&bundle, &bytes, &serde_json::to_vec(&finding).unwrap()).unwrap(),
            )
            .unwrap();
            let object = &report["object"];
            assert_eq!(object["id"], "obj");
            assert_eq!(object["label"], "Save");
            assert_eq!(
                object
                    .get("contextLabel")
                    .and_then(serde_json::Value::as_str),
                expected
            );
            assert_eq!(
                object.as_object().unwrap().len(),
                3 + usize::from(expected.is_some())
            );
        }
    }

    #[test]
    fn review_validates_anchor_and_reports_only_explicit_direct_record_ids() {
        let bundle = serde_json::json!({"schemaVersion":1, "versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component","source":"Unneeded metadata"},
                {"id":"d","label":"Data","kind":"data"},
                {"id":"a","label":"Action","kind":"action"},
                {"id":"e","label":"Evidence","kind":"evidence"},
                {"id":"x","label":"Indirect","kind":"evidence"},
                {"id":"i","label":"Inferred","kind":"evidence"},
                {"id":"s","label":"Session","kind":"session","status":null}
            ],"edges":[
                {"from":"c","to":"a","type":"documentedBy","note":"Unneeded metadata"},
                {"from":"e","to":"c","type":"affects"},
                {"from":"c","to":"e","type":"supportedBy"},
                {"from":"c","to":"i","type":"supportedBy","inferred":true},
                {"from":"i","to":"c","type":"affects","inferred":true},
                {"from":"c","to":"d","type":"supportedBy"},
                {"from":"d","to":"x","type":"documentedBy"},
                {"from":"a","to":"s","type":"recordedIn"}
            ]
        }]});
        let bundle_bytes = serde_json::to_vec(&bundle).unwrap();
        validate(&bundle_bytes).unwrap();
        let bundle: super::Bundle = serde_json::from_slice(&bundle_bytes).unwrap();
        let finding = serde_json::json!({
            "schemaVersion":1,
            "anchor":{"snapshotId":"v1","objectId":"c","runId":"run:1","candidateId":"candidate:1"},
            "title":"A finding","reproduction":"Click once","expected":"Accept","actual":"Reject"
        });
        let review_finding = |value: &serde_json::Value| {
            review(&bundle, &bundle_bytes, &serde_json::to_vec(value).unwrap())
        };
        let result = serde_json::to_value(review_finding(&finding).unwrap()).unwrap();
        assert_eq!(result["finding"], finding);
        assert_eq!(result["linkedRecordIds"], serde_json::json!(["a", "e"]));
        assert_eq!(result["unconfirmedRecordIds"], serde_json::json!(["i"]));
        assert_eq!(result["linkStatus"], "directLinksFound");
        assert_eq!(result["bundleVerification"], "legacyUnverified");
        assert_eq!(result["outgoingEdges"].as_array().unwrap().len(), 4);
        assert_eq!(result["outgoingEdges"][2]["inferred"], true);
        assert_eq!(result["incomingEdges"][1]["inferred"], true);
        assert_eq!(
            result["object"],
            serde_json::json!({"id":"c","label":"Component","kind":"component"})
        );
        assert!(result["outgoingEdges"][0].get("note").is_none());

        let mut inferred_only = finding.clone();
        inferred_only["anchor"]["objectId"] = "i".into();
        let result = serde_json::to_value(review_finding(&inferred_only).unwrap()).unwrap();
        assert_eq!(result["linkedRecordIds"], serde_json::json!([]));
        assert_eq!(result["unconfirmedRecordIds"], serde_json::json!([]));
        assert_eq!(result["linkStatus"], "noDirectLinks");

        let mut no_links = finding.clone();
        no_links["anchor"]["objectId"] = "s".into();
        no_links["anchor"]["candidateId"] = serde_json::Value::Null;
        let result = serde_json::to_value(review_finding(&no_links).unwrap()).unwrap();
        assert_eq!(result["finding"], no_links);
        assert_eq!(result["linkStatus"], "noDirectLinks");
        assert_eq!(result["linkedRecordIds"], serde_json::json!([]));
        assert_eq!(result["incomingEdges"].as_array().unwrap().len(), 1);
        assert_eq!(
            result["object"].get("status"),
            Some(&serde_json::Value::Null)
        );
        no_links["anchor"]["objectId"] = "not-a-node".into();
        assert!(matches!(
            review_finding(&no_links),
            Err(ReviewError::AnchorNotFound(_))
        ));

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
        assert!(
            matches!(review_finding(&bad), Err(ReviewError::InvalidFinding(reason)) if reason.contains("requires"))
        );
        for field in ["", "/anchor"] {
            let mut bad = finding.clone();
            bad.pointer_mut(field).unwrap()["private-metadata"] = "not echoed".into();
            assert!(!review_finding(&bad)
                .err()
                .unwrap()
                .to_string()
                .contains("private-metadata"));
        }

        // Duplicate keys cannot be expressed through a Value fixture — raw
        // bytes only. They are strict failures, never last-key-wins.
        let duplicate = br#"{"schemaVersion":1,"anchor":{"snapshotId":"v1","objectId":"a","objectId":"c"},"title":"t","reproduction":"r","expected":"e","actual":"a"}"#;
        assert!(review(&bundle, &bundle_bytes, duplicate).is_err());
    }

    #[test]
    fn review_treats_confirmation_as_the_lifecycle_of_a_link() {
        let bundle = serde_json::json!({"schemaVersion":1, "versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component",
                 "pluginData":{"adapter.id":"figma:frame-42"},
                 "codeLinks":[{"path":"src/c.ts","symbol":"render","language":"typescript"}]},
                {"id":"e","label":"Confirmed","kind":"evidence"},
                {"id":"u","label":"Unresolved","kind":"evidence"},
                {"id":"t","label":"Stale","kind":"evidence"}
            ],"edges":[
                {"from":"c","to":"e","type":"supportedBy","inferred":true,
                 "confirmation":{"state":"confirmed","sinceVersion":"v1"}},
                {"from":"c","to":"u","type":"supportedBy",
                 "confirmation":{"state":"unresolved","note":"not reviewed"}},
                {"from":"c","to":"t","type":"supportedBy",
                 "confirmation":{"state":"stale"}}
            ]
        }]});
        let bundle_bytes = serde_json::to_vec(&bundle).unwrap();
        validate(&bundle_bytes).unwrap();
        let bundle: super::Bundle = serde_json::from_slice(&bundle_bytes).unwrap();
        let finding = serde_json::json!({
            "schemaVersion":1,
            "anchor":{"snapshotId":"v1","objectId":"c","runId":"run:1","candidateId":null},
            "title":"A finding","reproduction":"Click once","expected":"Accept","actual":"Reject"
        });
        let result = serde_json::to_value(
            review(
                &bundle,
                &bundle_bytes,
                &serde_json::to_vec(&finding).unwrap(),
            )
            .unwrap(),
        )
        .unwrap();
        // An explicit confirmed state overrides the inferred origin flag.
        assert_eq!(result["linkedRecordIds"], serde_json::json!(["e"]));
        assert_eq!(
            result["unconfirmedRecordIds"],
            serde_json::json!(["t", "u"])
        );
        assert_eq!(result["linkStatus"], "directLinksFound");
        assert_eq!(
            result["outgoingEdges"][0]["confirmation"]["state"],
            "confirmed"
        );
        // Controlled channels are never echoed into review output.
        assert!(result["object"].get("pluginData").is_none());
        assert!(result["object"].get("codeLinks").is_none());
        let serialized = result.to_string();
        assert!(!serialized.contains("figma:frame-42"));
        assert!(!serialized.contains("src/c.ts"));
    }

    #[test]
    fn validate_bounds_mapping_candidate_provenance() {
        let valid_candidate = serde_json::json!({
            "extractor":"fastembed-rs","extractorVersion":"7.8.0","model":"AllMiniLML6V2Q",
            "modelRevision":"751bff37182d3f1213fa05d7196b954e230abad9",
            "inputDigest":"0".repeat(64),"score":0.5,"path":"src/a.ts","symbol":"alpha",
            "matchedFields":["label<->symbol"]
        });
        let base = serde_json::json!({"schemaVersion":1,"versions":[{"id":"v1","label":"Review","nodes":[
            {"id":"c","label":"Component","kind":"component"},{"id":"s","label":"Service","kind":"service"}
        ],"edges":[{"from":"c","to":"s","type":"calls","inferred":true,"mappingCandidate":valid_candidate}]}]});
        validate(&serde_json::to_vec(&base).unwrap()).unwrap();
        for (field, value) in [
            ("inputDigest", serde_json::json!("A".repeat(64))),
            ("score", serde_json::json!(1.2)),
            ("matchedFields", serde_json::json!(vec!["x"; 33])),
        ] {
            let mut bad = base.clone();
            bad["versions"][0]["edges"][0]["mappingCandidate"][field] = value;
            assert!(validate(&serde_json::to_vec(&bad).unwrap()).is_err(), "{field}");
        }
        let mut unknown = base.clone();
        unknown["versions"][0]["edges"][0]["mappingCandidate"]["unexpected"] = true.into();
        assert!(validate(&serde_json::to_vec(&unknown).unwrap()).is_err());
    }

    #[test]
    fn validate_rejects_malformed_channel_fields() {
        let base = serde_json::json!({"schemaVersion":1, "versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component",
                 "pluginData":{"adapter.id":"ok"},
                 "codeLinks":[{"path":"src/c.ts","symbol":"render"}]},
                {"id":"e","label":"Evidence","kind":"evidence"}
            ],"edges":[
                {"from":"c","to":"e","type":"supportedBy",
                 "confirmation":{"state":"confirmed"}}
            ]
        }]});
        validate(&serde_json::to_vec(&base).unwrap()).unwrap();

        let cases: Vec<(&str, serde_json::Value)> = vec![
            // Keys must be namespaced ("name.subkey") and bounded.
            (
                "/versions/0/nodes/0/pluginData",
                serde_json::json!({"unscoped":"x"}),
            ),
            (
                "/versions/0/nodes/0/pluginData",
                serde_json::json!({"adapter.":"x"}),
            ),
            (
                "/versions/0/nodes/0/pluginData",
                serde_json::json!({"a..b":"x"}),
            ),
            (
                "/versions/0/nodes/0/pluginData",
                serde_json::json!({"a.".repeat(70): "x"}),
            ),
            (
                "/versions/0/nodes/0/pluginData",
                serde_json::json!({"a.b":"x\ny"}),
            ),
            (
                "/versions/0/nodes/0/codeLinks",
                serde_json::json!([{"path":" ","symbol":"s"}]),
            ),
            (
                "/versions/0/nodes/0/codeLinks",
                serde_json::json!([{"path":"p","symbol":"white space"}]),
            ),
            (
                "/versions/0/edges/0/confirmation/state",
                serde_json::json!("bogus"),
            ),
            // Positional arrays parse as structs but disagree with the
            // raw-JSON consumers that read named keys.
            (
                "/versions/0/nodes/0/codeLinks",
                serde_json::json!([["src/c.ts", "render"]]),
            ),
            (
                "/versions/0/edges/0/confirmation",
                serde_json::json!(["stale"]),
            ),
        ];
        for (field, value) in cases {
            let mut bad = base.clone();
            *bad.pointer_mut(field).unwrap() = value;
            assert!(
                validate(&serde_json::to_vec(&bad).unwrap()).is_err(),
                "{field}"
            );
        }

        // A repeated key inside a channel object must not silently
        // collapse to its last value.
        let duplicate = r#"{"schemaVersion":1,"versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component"},
                {"id":"e","label":"Evidence","kind":"evidence"}
            ],"edges":[
                {"from":"c","to":"e","type":"supportedBy",
                 "confirmation":{"state":"confirmed","state":"stale"}}
            ]
        }]}"#;
        assert!(validate(duplicate.as_bytes()).is_err());
        let duplicate_link = r#"{"schemaVersion":1,"versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component",
                 "codeLinks":[{"path":"src/a.ts","path":"src/b.ts","symbol":"render"}]},
                {"id":"e","label":"Evidence","kind":"evidence"}
            ],"edges":[]}
        ]}"#;
        assert!(validate(duplicate_link.as_bytes()).is_err());
        let duplicate_data = r#"{"schemaVersion":1,"versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component",
                 "pluginData":{"adapter.id":"one","adapter.id":"two"}},
                {"id":"e","label":"Evidence","kind":"evidence"}
            ],"edges":[]}
        ]}"#;
        assert!(validate(duplicate_data.as_bytes()).is_err());
    }

    #[test]
    fn schema_version_assessment_distinguishes_legacy_current_and_compatible_newer() {
        let bundle = |schema_version: serde_json::Value| serde_json::to_vec(&serde_json::json!({
            "schemaVersion": schema_version,
            "versions":[{"id":"v1","label":"Review","nodes":[{"id":"c","label":"Component","kind":"component"}],"edges":[]}]
        })).unwrap();

        let legacy = validate(&bundle(serde_json::json!(1))).unwrap();
        assert!(matches!(legacy.compatibility, SchemaCompatibility::LegacyV1));
        assert_eq!(legacy.input_version, "1");

        let current = validate(&bundle(serde_json::json!("1.0.0"))).unwrap();
        assert!(matches!(current.compatibility, SchemaCompatibility::Current));
        assert_eq!(current.input_version, "1.0.0");

        let newer = validate(&bundle(serde_json::json!("1.1.0"))).unwrap();
        assert!(matches!(newer.compatibility, SchemaCompatibility::CompatibleNewer));
        assert_eq!(newer.input_version, "1.1.0");

        let build = validate(&bundle(serde_json::json!("1.0.0+build.7"))).unwrap();
        assert!(matches!(build.compatibility, SchemaCompatibility::Current));
        assert_eq!(build.input_version, "1.0.0+build.7");
    }

    #[test]
    fn schema_version_assessment_rejects_unsupported_and_prerelease_versions() {
        let bundle = |schema_version: serde_json::Value| serde_json::to_vec(&serde_json::json!({
            "schemaVersion": schema_version,
            "versions":[{"id":"v1","label":"Review","nodes":[{"id":"c","label":"Component","kind":"component"}],"edges":[]}]
        })).unwrap();

        for version in [
            serde_json::json!(2),
            serde_json::json!("2.0.0"),
            serde_json::json!("1.0"),
            serde_json::json!("1.1.0-alpha"),
        ] {
            assert!(validate(&bundle(version)).is_err());
        }
    }

    #[test]
    fn schema_version_assessment_tolerates_unknown_additive_fields() {
        let bytes = serde_json::to_vec(&serde_json::json!({
            "schemaVersion":"1.0.0",
            "futureRootField":{"nested":true},
            "versions":[{
                "id":"v1","label":"Review",
                "futureVersionField":1,
                "nodes":[{"id":"c","label":"Component","kind":"component","futureNodeField":"x"}],
                "edges":[]
            }]
        })).unwrap();
        let assessment = validate(&bytes).unwrap();
        assert!(matches!(assessment.compatibility, SchemaCompatibility::Current));
    }

    #[test]
    fn migrate_bundle_rewrites_legacy_marker_and_preserves_unknown_fields() {
        let input = serde_json::to_vec(&serde_json::json!({
            "schemaVersion":1,
            "futureRootField":{"kept":true},
            "versions":[{
                "id":"v1","label":"Review","futureVersionField":"kept",
                "nodes":[{"id":"c","label":"Component","kind":"component","futureNodeField":3}],
                "edges":[{"from":"c","to":"c","type":"dependsOn","futureEdgeField":"kept"}]
            }]
        })).unwrap();
        let migrated = migrate_bundle_bytes(&input).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&migrated).unwrap();
        assert_eq!(value["schemaVersion"], serde_json::json!("1.0.0"));
        assert_eq!(value["futureRootField"], serde_json::json!({"kept":true}));
        assert_eq!(value["versions"][0]["futureVersionField"], serde_json::json!("kept"));
        assert_eq!(value["versions"][0]["nodes"][0]["futureNodeField"], serde_json::json!(3));
        assert_eq!(value["versions"][0]["edges"][0]["futureEdgeField"], serde_json::json!("kept"));
    }

    #[test]
    fn migrate_bundle_preserves_exact_numeric_lexemes() {
        let precise = "1.23456789012345678901234567890123456789";
        let input = format!(
            r#"{{"schemaVersion":1,"precision":{precise},"versions":[{{"id":"v1","label":"Review","nodes":[{{"id":"c","label":"Component","kind":"component","precision":{precise}}}],"edges":[]}}]}}"#
        );
        let migrated = migrate_bundle_bytes(input.as_bytes()).unwrap();
        let migrated_text = String::from_utf8(migrated).unwrap();
        assert_eq!(migrated_text.matches(precise).count(), 2, "{migrated_text}");
    }

    #[test]
    fn migrate_bundle_rejects_output_over_the_readable_ceiling() {
        assert!(ensure_migrated_size_readable(MAX_BUNDLE_BYTES as usize).is_err());
        assert!(ensure_migrated_size_readable(MAX_BUNDLE_BYTES as usize - 6).is_ok());
    }

    #[test]
    fn migrate_bundle_rejects_duplicate_keys_and_already_semver_inputs() {
        let duplicate = br#"{"schemaVersion":1,"schemaVersion":1,"versions":[{"id":"v1","label":"Review","nodes":[{"id":"c","label":"Component","kind":"component"}],"edges":[]}]}"#;
        let error = migrate_bundle_bytes(duplicate).unwrap_err();
        assert!(error.contains("duplicate object key"), "{error}");

        let already = serde_json::to_vec(&serde_json::json!({
            "schemaVersion":"1.0.0",
            "versions":[{"id":"v1","label":"Review","nodes":[{"id":"c","label":"Component","kind":"component"}],"edges":[]}]
        })).unwrap();
        let error = migrate_bundle_bytes(&already).unwrap_err();
        assert!(error.contains("already semver"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn migrate_output_uses_private_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pt-migrate-permissions-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let input = dir.join("input.json");
        let output = dir.join("output.json");
        std::fs::write(&input, "{}").unwrap();
        std::fs::set_permissions(&input, std::fs::Permissions::from_mode(0o640)).unwrap();
        write_new_file(&output, b"{}").unwrap();
        assert_eq!(std::fs::metadata(&output).unwrap().permissions().mode() & 0o777, 0o600);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn review_binds_finding_to_the_exported_bundle_bytes() {
        let bundle_json = serde_json::json!({"schemaVersion":1,"versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component"},
                {"id":"e","label":"Evidence","kind":"evidence"}
            ],"edges":[{"from":"c","to":"e","type":"supportedBy"}]
        }]});
        let bytes = serde_json::to_vec(&bundle_json).unwrap();
        validate(&bytes).unwrap();
        let bundle: super::Bundle = serde_json::from_slice(&bytes).unwrap();
        let mut finding = serde_json::json!({
            "schemaVersion":1,
            "anchor":{"snapshotId":"v1","objectId":"c","bundleSha256":sha256_hex(&bytes)},
            "title":"A finding","reproduction":"Click once","expected":"Accept","actual":"Reject"
        });
        let review_finding = |bundle_bytes: &[u8], value: &serde_json::Value| {
            review(&bundle, bundle_bytes, &serde_json::to_vec(value).unwrap())
        };

        // Same snapshot and object IDs, but one appended space: the hash
        // proves this is not the bundle the finding was exported from.
        let mut swapped = bytes.clone();
        swapped.push(b' ');
        assert!(matches!(
            review_finding(&swapped, &finding),
            Err(ReviewError::BundleMismatch { .. })
        ));

        let report = serde_json::to_value(review_finding(&bytes, &finding).unwrap()).unwrap();
        assert_eq!(report["bundleVerification"], "verified");
        assert_eq!(report["linkedRecordIds"], serde_json::json!(["e"]));

        for hash in ["xyz", &"a".repeat(63)] {
            finding["anchor"]["bundleSha256"] = (*hash).into();
            assert!(matches!(
                review_finding(&bytes, &finding),
                Err(ReviewError::InvalidFinding(_))
            ));
        }
        // Uppercase hex is still the same digest.
        finding["anchor"]["bundleSha256"] = sha256_hex(&bytes).to_uppercase().into();
        let report = serde_json::to_value(review_finding(&bytes, &finding).unwrap()).unwrap();
        assert_eq!(report["bundleVerification"], "verified");

        finding["anchor"]["bundleSha256"] = sha256_hex(b"other").into();
        assert!(matches!(
            review_finding(&bytes, &finding),
            Err(ReviewError::BundleMismatch { .. })
        ));

        // Explicit null and a missing field both mark a legacy finding that
        // predates bundle hashing; its anchor still resolves.
        finding["anchor"]
            .as_object_mut()
            .unwrap()
            .remove("bundleSha256");
        for value in [finding.clone(), {
            let mut f = finding.clone();
            f["anchor"]["bundleSha256"] = serde_json::Value::Null;
            f
        }] {
            let report = serde_json::to_value(review_finding(&bytes, &value).unwrap()).unwrap();
            assert_eq!(report["bundleVerification"], "legacyUnverified");
            assert_eq!(report["linkStatus"], "directLinksFound");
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
            assert!(validate(&bundle(from, to, relation)).is_ok(), "{relation}");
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

    #[test]
    fn validates_check_records_on_evidence_nodes_only() {
        let fixture = || {
            serde_json::json!({"schemaVersion":1,"versions":[
                {"id":"v1","label":"Before","nodes":[
                    {"id":"target:start","label":"Start","kind":"target"},
                    {"id":"evidence:health","label":"Health check","kind":"evidence",
                     "check":{"revision":"v1","method":"cli","expected":"rejects an incompatible instance","observed":"rejected as expected"}}],
                 "edges":[{"from":"target:start","to":"evidence:health","type":"supportedBy"}]},
                {"id":"v2","label":"After","nodes":[
                    {"id":"target:start","label":"Start","kind":"target"}],
                 "edges":[]}
            ]})
        };
        assert!(validate(&serde_json::to_vec(&fixture()).unwrap()).is_ok());

        let mut bad = fixture();
        bad["versions"][0]["nodes"][1]["kind"] = "service".into();
        assert!(validate(&serde_json::to_vec(&bad).unwrap())
            .unwrap_err()
            .contains("evidence"));

        let mut bad = fixture();
        bad["versions"][0]["nodes"][1]["check"]["revision"] = "v9".into();
        assert!(validate(&serde_json::to_vec(&bad).unwrap())
            .unwrap_err()
            .contains("not a snapshot"));

        let mut bad = fixture();
        bad["versions"][0]["nodes"][1]["check"]["revision"] = "v2".into();
        assert!(validate(&serde_json::to_vec(&bad).unwrap()).is_ok());

        for (field, value) in [
            ("method", serde_json::json!("")),
            ("method", serde_json::json!("cli\nsimulated")),
            ("expected", serde_json::json!("x".repeat(501))),
            ("observed", serde_json::json!("line\nbreak")),
            ("observed", serde_json::json!("x".repeat(501))),
        ] {
            let mut bad = fixture();
            bad["versions"][0]["nodes"][1]["check"][field] = value;
            assert!(
                validate(&serde_json::to_vec(&bad).unwrap()).is_err(),
                "{field}"
            );
        }

        // An empty or blank observed is valid: it is the identified-but-not-run state.
        for value in [serde_json::json!(""), serde_json::json!("  ")] {
            let mut good = fixture();
            good["versions"][0]["nodes"][1]["check"]["observed"] = value;
            assert!(validate(&serde_json::to_vec(&good).unwrap()).is_ok());
        }

        let mut bad = fixture();
        bad["versions"][0]["nodes"][1]["check"]["verdict"] = "pass".into();
        assert!(validate(&serde_json::to_vec(&bad).unwrap()).is_err());
    }

    #[test]
    fn archived_bundle_selection_reads_exact_bytes_and_rejects_corruption() {
        let root = std::env::temp_dir().join(format!(
            "pt-select-bundle-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or_default()
        ));
        let archived = serde_json::json!({"schemaVersion":1,"versions":[{"id":"v1","label":"Archived","nodes":[{"id":"target:start","label":"Archived start","kind":"target"}],"edges":[]}]});
        let archived_bytes = serde_json::to_vec(&archived).unwrap();
        let archived_digest = sha256_hex(&archived_bytes);
        let finding = serde_json::to_vec(&serde_json::json!({
            "schemaVersion":1,
            "anchor":{"snapshotId":"v1","objectId":"target:start","bundleSha256":archived_digest},
            "title":"t","reproduction":"r","expected":"e","actual":"a"
        }))
        .unwrap();
        super::findings::save_finding(
            &root,
            &finding,
            &archived_digest,
            &archived_bytes,
            sha256_hex,
        )
        .unwrap();

        let current = serde_json::json!({"schemaVersion":1,"versions":[{"id":"v1","label":"Current","nodes":[{"id":"target:other","label":"Other","kind":"target"}],"edges":[]}]});
        let current_bytes = serde_json::to_vec(&current).unwrap();
        let state = super::ServerState::new(current_bytes.clone(), "read-only", None);
        let selected = select_bundle(&state, &root, Some(&archived_digest)).unwrap();
        assert_eq!(selected.as_ref().versions[0].nodes[0].id, "target:start");
        let current_digest = state.read_live().sha256.clone();
        let current = select_bundle(&state, &root, Some(&current_digest.to_uppercase())).unwrap();
        assert_eq!(current.as_ref().versions[0].nodes[0].id, "target:other");
        assert!(matches!(
            select_bundle(&state, &root, Some("not-a-digest")),
            Err(BundleSelectionError::InvalidDigest)
        ));
        std::fs::write(
            root.join("bundles").join(format!("{archived_digest}.json")),
            b"corrupted",
        )
        .unwrap();
        assert!(matches!(
            select_bundle(&state, &root, Some(&archived_digest)),
            Err(BundleSelectionError::DigestMismatch)
        ));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn read_bundle_rejects_a_file_over_the_size_limit() {
        let dir = std::env::temp_dir().join(format!("pt-oversized-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("big.bundle.json");
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(MAX_BUNDLE_BYTES + 1).unwrap();
        drop(file);
        let error = read_bundle(&path).unwrap_err();
        assert!(error.to_string().contains("over the"));
        std::fs::remove_dir_all(&dir).ok();
    }

    fn http_test_root(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "pt-http-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or_default()
        ));
        let _ = std::fs::remove_dir_all(&root);
        root
    }

    fn http_fixture() -> (Vec<u8>, String, Vec<u8>) {
        let bundle = serde_json::to_vec(&serde_json::json!({"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}))
            .unwrap();
        let digest = sha256_hex(&bundle);
        let finding = serde_json::to_vec(&serde_json::json!({
            "schemaVersion":1,
            "anchor":{"snapshotId":"v1","objectId":"target:start","bundleSha256":digest},
            "title":"Start fails","reproduction":"click","expected":"starts","actual":"fails"
        }))
        .unwrap();
        (bundle, digest, finding)
    }

    #[test]
    fn finding_detail_uses_verified_bytes_and_reports_integrity() {
        let root = http_test_root("detail");
        let (bundle, digest, finding) = http_fixture();
        let id = super::findings::save_finding(&root, &finding, &digest, &bundle, sha256_hex).unwrap();
        let path = root.join("findings").join(format!("{id}.json"));
        let mut stored: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        stored["meta"]["title"] = serde_json::json!("edited cache");
        std::fs::write(&path, serde_json::to_string_pretty(&stored).unwrap()).unwrap();

        let detail = super::finding_detail_value(&root, &id).unwrap();
        assert_eq!(detail["finding"]["title"], serde_json::json!("Start fails"));
        assert_eq!(detail["meta"]["title"], serde_json::json!("Start fails"));
        assert_eq!(detail["findingIntegrity"], serde_json::json!("rehashed"));
        assert_eq!(detail["meta"]["originalBundleAvailable"], serde_json::json!(true));
        let list = super::findings::list_findings(&root).unwrap();
        assert_eq!(list[0]["title"], serde_json::json!("Start fails"));
        assert_eq!(list[0]["findingIntegrity"], serde_json::json!("rehashed"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn finding_detail_includes_runtime_evidence_from_receipt_bytes() {
        let root = http_test_root("runtime-detail");
        let (bundle, digest, _) = http_fixture();
        let mut finding: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        finding["anchor"]["objectId"] = "target:start".into();
        finding["anchor"]["bundleSha256"] = digest.clone().into();
        let bytes = serde_json::to_vec(&finding).unwrap();
        let id = super::findings::save_finding(&root, &bytes, &digest, &bundle, sha256_hex).unwrap();
        let detail = super::finding_detail_value(&root, &id).unwrap();
        assert_eq!(detail["runtimeEvidence"]["status"], "selfReportedConsistent");
        assert_eq!(detail["bundleVerification"], "verified");
        assert_eq!(detail["laterReproduction"]["status"], "notSupplied");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn finding_detail_compares_explicit_later_reproduction_by_id() {
        let root = http_test_root("later-detail");
        let (bundle, digest, _) = http_fixture();
        let mut a: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        a["anchor"]["objectId"] = "target:start".into();
        a["anchor"]["bundleSha256"] = digest.clone().into();
        let mut b = a.clone();
        b["anchor"]["runId"] = "run-2".into();
        b["runReceipt"]["runId"] = "run-2".into();
        let a_id = super::findings::save_finding(&root, &serde_json::to_vec(&a).unwrap(), &digest, &bundle, sha256_hex).unwrap();
        let b_id = super::findings::save_finding(&root, &serde_json::to_vec(&b).unwrap(), &digest, &bundle, sha256_hex).unwrap();
        let detail = super::finding_detail_value_with_reproduction(&root, &a_id, Some(&b_id)).unwrap();
        assert_eq!(detail["laterReproduction"]["status"], "supplied");
        assert_eq!(detail["laterReproduction"]["runId"], "run-2");
        let missing = super::finding_detail_value_with_reproduction(&root, &a_id, Some(&"00".repeat(32))).unwrap();
        assert_eq!(missing["laterReproduction"]["status"], "notComparable");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn finding_bundle_uses_digest_from_verified_anchor_not_cached_meta() {
        let root = http_test_root("bundle-digest");
        let (bundle, digest, finding) = http_fixture();
        let id = super::findings::save_finding(&root, &finding, &digest, &bundle, sha256_hex).unwrap();
        let path = root.join("findings").join(format!("{id}.json"));
        let mut stored: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        stored["meta"]["bundleDigest"] = serde_json::json!("0".repeat(64));
        std::fs::write(&path, serde_json::to_string_pretty(&stored).unwrap()).unwrap();

        assert_eq!(super::finding_archive_digest(&root, &id).unwrap(), digest);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn damaged_v2_detail_and_bundle_lookup_fail_instead_of_using_cache() {
        let root = http_test_root("damaged");
        let (bundle, digest, finding) = http_fixture();
        let id = super::findings::save_finding(&root, &finding, &digest, &bundle, sha256_hex).unwrap();
        let path = root.join("findings").join(format!("{id}.json"));
        let mut stored: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        stored["submittedJson"] = serde_json::json!(stored["submittedJson"].as_str().unwrap().replace("Start fails", "Changed claim"));
        std::fs::write(&path, serde_json::to_string_pretty(&stored).unwrap()).unwrap();

        assert!(matches!(
            super::finding_detail_value(&root, &id),
            Err(super::findings::LoadError::Corrupt(_))
        ));
        assert!(matches!(
            super::finding_archive_digest(&root, &id),
            Err(super::findings::LoadError::Corrupt(_))
        ));
        let list = super::findings::list_findings(&root).unwrap();
        assert_eq!(list[0]["damaged"], serde_json::json!(true));
        let _ = std::fs::remove_dir_all(root);
    }

    fn review_fixture() -> (super::Bundle, Vec<u8>) {
        let bundle = serde_json::json!({"schemaVersion":1,"versions":[{
            "id":"v1","label":"Review","nodes":[
                {"id":"c","label":"Component","kind":"component"},
                {"id":"e","label":"Evidence","kind":"evidence"}
            ],"edges":[{"from":"c","to":"e","type":"supportedBy"}]
        }]});
        let bytes = serde_json::to_vec(&bundle).unwrap();
        validate(&bytes).unwrap();
        (serde_json::from_slice(&bytes).unwrap(), bytes)
    }

    fn submitted_review_finding(title: &str) -> Vec<u8> {
        format!(
            "{{\r\n  \"schemaVersion\": 1,\r\n  \"anchor\": {{\"snapshotId\": \"v1\", \"objectId\": \"c\"}},\r\n  \"title\": \"{title}\",\r\n  \"reproduction\": \"click\",\r\n  \"expected\": \"accept\",\r\n  \"actual\": \"reject\"\r\n}}\n"
        )
        .into_bytes()
    }

    fn v2_envelope(submitted: &[u8], id: &str, cached_title: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "envelopeVersion": 2,
            "submittedJson": String::from_utf8(submitted.to_vec()).unwrap(),
            "meta": {
                "findingId": id,
                "bundleDigest": "0".repeat(64),
                "snapshotId": "edited-snapshot",
                "objectId": "edited-object",
                "title": cached_title
            }
        }))
        .unwrap()
    }

    #[test]
    fn review_v2_envelope_uses_submitted_bytes_and_reports_rehashed() {
        let (bundle, bundle_bytes) = review_fixture();
        let submitted = submitted_review_finding("Submitted title");
        let id = sha256_hex(&submitted);
        let envelope = v2_envelope(&submitted, &id, "Edited cache title");
        let result = serde_json::to_value(review(&bundle, &bundle_bytes, &envelope).unwrap()).unwrap();
        assert_eq!(result["finding"]["title"], serde_json::json!("Submitted title"));
        assert_eq!(result["findingIntegrity"], serde_json::json!("rehashed"));
    }

    #[test]
    fn review_legacy_envelope_reports_legacy_unrehashable() {
        let (bundle, bundle_bytes) = review_fixture();
        let legacy = serde_json::to_vec(&serde_json::json!({
            "finding": serde_json::from_slice::<serde_json::Value>(&submitted_review_finding("Legacy title")).unwrap(),
            "meta": {"findingId":"a".repeat(64)}
        }))
        .unwrap();
        let result = serde_json::to_value(review(&bundle, &bundle_bytes, &legacy).unwrap()).unwrap();
        assert_eq!(result["finding"]["title"], serde_json::json!("Legacy title"));
        assert_eq!(result["findingIntegrity"], serde_json::json!("legacy-unrehashable"));
    }

    #[test]
    fn review_damaged_v2_envelope_is_invalid_input() {
        let (bundle, bundle_bytes) = review_fixture();
        let submitted = submitted_review_finding("Original title");
        let id = sha256_hex(&submitted);
        let damaged_text = String::from_utf8(submitted.clone()).unwrap().replace("Original title", "Changed title");
        let damaged = serde_json::to_vec(&serde_json::json!({
            "envelopeVersion": 2,
            "submittedJson": damaged_text,
            "meta": {"findingId": id}
        }))
        .unwrap();
        assert!(matches!(
            review(&bundle, &bundle_bytes, &damaged),
            Err(ReviewError::InvalidFinding(_))
        ));
        assert!(super::normalize_review_input(&damaged, Some(&"f".repeat(64))).is_err());
    }

    #[test]
    fn review_v2_envelope_rejects_duplicate_keys_inside_submitted_receipt() {
        let (bundle, bundle_bytes) = review_fixture();
        let valid = String::from_utf8(receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        let duplicated = valid.replacen(
            "\"kind\":\"assembly-simulation\"",
            "\"kind\":\"assembly-simulation\",\"kind\":\"assembly-simulation\"",
            1,
        );
        assert_ne!(valid, duplicated);
        let submitted = duplicated.into_bytes();
        let id = sha256_hex(&submitted);
        let envelope = v2_envelope(&submitted, &id, "cached");
        assert!(matches!(
            review(&bundle, &bundle_bytes, &envelope),
            Err(ReviewError::InvalidFinding(_))
        ));
    }

    #[test]
    fn bare_finding_report_omits_finding_integrity() {
        let (bundle, bundle_bytes) = review_fixture();
        let bare = submitted_review_finding("Bare title");
        let result = serde_json::to_value(review(&bundle, &bundle_bytes, &bare).unwrap()).unwrap();
        assert!(result.get("findingIntegrity").is_none());
    }

    fn receipt_finding(occupied: serde_json::Value) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "schemaVersion":2,
            "anchor":{"snapshotId":"v1","objectId":"c","runId":"run-1","candidateId":"A"},
            "runReceipt":{
                "schemaVersion":1,"kind":"assembly-simulation","provenance":"self-reported-workbench-observation",
                "capturedAt":"2026-11-25T09:30:00.000Z","runId":"run-1","snapshotId":"v1",
                "core":[[0,0]],
                "installed":{"id":"B","cells":[[1,0],[2,0]]},
                "occupied":occupied,
                "observations":[
                    {"candidate":{"id":"A","cells":[[0,0],[1,0]]},"result":"overlap","overlaps":[[0,0]]},
                    {"candidate":{"id":"B","cells":[[1,0],[2,0]]},"result":"placed","overlaps":[]}
                ]
            },
            "title":"Receipt finding","reproduction":"run","expected":"visible","actual":"hidden"
        })).unwrap()
    }

    #[test]
    fn review_v2_receipt_reports_consistent_runtime_evidence() {
        let (bundle, bundle_bytes) = review_fixture();
        let finding = receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]));
        let result = serde_json::to_value(review(&bundle, &bundle_bytes, &finding).unwrap()).unwrap();
        assert_eq!(result["runtimeEvidence"]["status"], "selfReportedConsistent");
        assert_eq!(result["runtimeEvidence"]["runId"], "run-1");
        assert_eq!(result["runtimeEvidence"]["receiptSummary"]["observationCount"], 2);
        assert_eq!(result["runtimeEvidence"]["receiptSummary"]["candidateResult"], "overlap");
    }

    #[test]
    fn review_v2_receipt_conflict_is_reported_without_failing_review() {
        let (bundle, bundle_bytes) = review_fixture();
        let finding = receipt_finding(serde_json::json!([[0,0],[1,0]]));
        let result = serde_json::to_value(review(&bundle, &bundle_bytes, &finding).unwrap()).unwrap();
        assert_eq!(result["runtimeEvidence"]["status"], "receiptInconsistent");
        assert!(result["runtimeEvidence"]["conflicts"].as_array().unwrap().iter().any(|v| v == "/runReceipt/occupied"));
    }

    #[test]
    fn receipt_occupancy_is_checked_against_installation_not_observed_candidate() {
        let (bundle, bundle_bytes) = review_fixture();
        let mut value: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[2,0]]))).unwrap();
        value["runReceipt"]["installed"]["cells"] = serde_json::json!([[2,0]]);
        let result = serde_json::to_value(review(&bundle, &bundle_bytes, &serde_json::to_vec(&value).unwrap()).unwrap()).unwrap();
        let conflicts = result["runtimeEvidence"]["conflicts"].as_array().unwrap();
        assert!(conflicts.iter().any(|v| v == "/runReceipt/installed"));
        assert!(!conflicts.iter().any(|v| v == "/runReceipt/occupied"));
    }

    #[test]
    fn receipt_boundary_coordinates_do_not_overflow_edge_checks() {
        let (bundle, bundle_bytes) = review_fixture();
        let mut value: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0]]))).unwrap();
        value["runReceipt"]["observations"] = serde_json::json!([
            {"candidate":{"id":"A","cells":[[2147483647,0],[-2147483648,0]]},"result":"no-edge-contact","overlaps":[]}
        ]);
        value["runReceipt"].as_object_mut().unwrap().remove("installed");
        let result = review(&bundle, &bundle_bytes, &serde_json::to_vec(&value).unwrap()).unwrap();
        assert_eq!(result.runtime_evidence["status"], "selfReportedConsistent");
    }

    #[test]
    fn malformed_receipt_timestamp_is_rejected() {
        let (bundle, bundle_bytes) = review_fixture();
        let mut value: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        value["runReceipt"]["capturedAt"] = "2026-11-25 09:30:00.000Z".into();
        assert!(matches!(
            review(&bundle, &bundle_bytes, &serde_json::to_vec(&value).unwrap()),
            Err(ReviewError::InvalidFinding(_))
        ));
        value["runReceipt"]["capturedAt"] = "2026-13-25T09:30:00.000Z".into();
        assert!(matches!(
            review(&bundle, &bundle_bytes, &serde_json::to_vec(&value).unwrap()),
            Err(ReviewError::InvalidFinding(_))
        ));
    }

    #[test]
    fn later_reproduction_compares_a_distinct_consistent_run() {
        let (bundle, bundle_bytes) = review_fixture();
        let digest = sha256_hex(&bundle_bytes);
        let mut a: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        a["anchor"]["bundleSha256"] = digest.clone().into();
        let mut b = a.clone();
        b["anchor"]["runId"] = "run-2".into();
        b["runReceipt"]["runId"] = "run-2".into();
        let report = review_with_reproduction(
            &bundle,
            &bundle_bytes,
            &serde_json::to_vec(&a).unwrap(),
            Some((&serde_json::to_vec(&b).unwrap(), None)),
        ).unwrap();
        let later = serde_json::to_value(&report).unwrap()["laterReproduction"].clone();
        assert_eq!(later["status"], "supplied");
        assert_eq!(later["runId"], "run-2");
        assert_eq!(later["receiptSummary"]["observationCount"], 2);
    }

    #[test]
    fn later_reproduction_rejects_original_receipt_run_mismatch() {
        let (bundle, bundle_bytes) = review_fixture();
        let digest = sha256_hex(&bundle_bytes);
        let mut a: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        a["anchor"]["bundleSha256"] = digest.clone().into();
        a["anchor"]["runId"] = "anchor-run".into();
        let mut b = a.clone();
        b["anchor"]["runId"] = "run-1".into();
        let report = review_with_reproduction(
            &bundle,
            &bundle_bytes,
            &serde_json::to_vec(&a).unwrap(),
            Some((&serde_json::to_vec(&b).unwrap(), None)),
        ).unwrap();
        let later = serde_json::to_value(&report).unwrap()["laterReproduction"].clone();
        assert_eq!(later["status"], "notComparable");
    }

    #[test]
    fn later_reproduction_rejects_same_run_or_inconsistent_receipt_without_changing_a() {
        let (bundle, bundle_bytes) = review_fixture();
        let digest = sha256_hex(&bundle_bytes);
        let mut a: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        a["anchor"]["bundleSha256"] = digest.clone().into();
        let a_bytes = serde_json::to_vec(&a).unwrap();
        let same = review_with_reproduction(&bundle, &bundle_bytes, &a_bytes, Some((&a_bytes, None))).unwrap();
        let later = serde_json::to_value(&same).unwrap()["laterReproduction"].clone();
        assert_eq!(later["status"], "notComparable");

        let mut b = a.clone();
        b["anchor"]["runId"] = "run-2".into();
        b["runReceipt"]["runId"] = "run-2".into();
        b["runReceipt"]["occupied"] = serde_json::json!([[0,0]]);
        let report = review_with_reproduction(
            &bundle,
            &bundle_bytes,
            &a_bytes,
            Some((&serde_json::to_vec(&b).unwrap(), None)),
        ).unwrap();
        let value = serde_json::to_value(&report).unwrap();
        assert_eq!(value["laterReproduction"]["status"], "notComparable");
        assert_eq!(value["runtimeEvidence"]["status"], "selfReportedConsistent");
    }

    #[test]
    fn positional_finding_or_anchor_arrays_are_rejected() {
        let (bundle, bundle_bytes) = review_fixture();
        let mut value: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        let positional_finding = serde_json::json!([
            value["schemaVersion"].clone(),
            value["anchor"].clone(),
            value["title"].clone(),
            value["reproduction"].clone(),
            value["expected"].clone(),
            value["actual"].clone(),
            value["runReceipt"].clone()
        ]);
        assert!(matches!(
            review(&bundle, &bundle_bytes, &serde_json::to_vec(&positional_finding).unwrap()),
            Err(ReviewError::InvalidFinding(_))
        ));
        let anchor = value["anchor"].as_object().unwrap();
        let positional_anchor = serde_json::json!([
            anchor["snapshotId"].clone(), anchor["objectId"].clone(), anchor["runId"].clone(), anchor["candidateId"].clone()
        ]);
        value["anchor"] = positional_anchor;
        assert!(matches!(
            review(&bundle, &bundle_bytes, &serde_json::to_vec(&value).unwrap()),
            Err(ReviewError::InvalidFinding(_))
        ));
    }

    #[test]
    fn malformed_v2_receipt_is_rejected_before_review() {
        let (bundle, bundle_bytes) = review_fixture();
        let mut value: serde_json::Value = serde_json::from_slice(&receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]))).unwrap();
        value["runReceipt"]["unexpected"] = true.into();
        assert!(matches!(
            review(&bundle, &bundle_bytes, &serde_json::to_vec(&value).unwrap()),
            Err(ReviewError::InvalidFinding(_))
        ));
        let mut null_receipt_v1: serde_json::Value = serde_json::from_slice(&submitted_review_finding("null receipt")).unwrap();
        null_receipt_v1["runReceipt"] = serde_json::Value::Null;
        assert!(matches!(
            review(&bundle, &bundle_bytes, &serde_json::to_vec(&null_receipt_v1).unwrap()),
            Err(ReviewError::InvalidFinding(_))
        ));
    }

    #[test]
    fn v1_runtime_evidence_distinguishes_missing_run_from_missing_receipt() {
        let (bundle, bundle_bytes) = review_fixture();
        let bare = serde_json::json!({"schemaVersion":1,"anchor":{"snapshotId":"v1","objectId":"c"},"title":"t","reproduction":"r","expected":"e","actual":"a"});
        let result = serde_json::to_value(review(&bundle,&bundle_bytes,&serde_json::to_vec(&bare).unwrap()).unwrap()).unwrap();
        assert_eq!(result["runtimeEvidence"]["status"], "notReferenced");
        let mut run_only = bare.clone();
        run_only["anchor"]["runId"] = "run-1".into();
        let result = serde_json::to_value(review(&bundle,&bundle_bytes,&serde_json::to_vec(&run_only).unwrap()).unwrap()).unwrap();
        assert_eq!(result["runtimeEvidence"]["status"], "receiptUnavailable");
    }

    #[test]
    fn save_validation_accepts_wellformed_v2_and_rejects_malformed() {
        let valid = receipt_finding(serde_json::json!([[0,0],[1,0],[2,0]]));
        assert!(super::validate_finding_for_save(&valid).is_ok());
        let mut malformed: serde_json::Value = serde_json::from_slice(&valid).unwrap();
        malformed["runReceipt"]["kind"] = "other".into();
        assert!(super::validate_finding_for_save(&serde_json::to_vec(&malformed).unwrap()).is_err());
    }

    #[test]
    fn one_edge_confirmation_writes_that_edge_and_leaves_another_unconfirmed() {
        let bundle = serde_json::json!({
            "schemaVersion": "1.0.0",
            "versions": [{
                "id": "scan",
                "label": "Scanned draft — all links unconfirmed",
                "nodes": [
                    {"id": "module:a.ts", "label": "a", "kind": "service"},
                    {"id": "module:b.ts", "label": "b", "kind": "service"},
                    {"id": "module:c.ts", "label": "c", "kind": "service"}
                ],
                "edges": [
                    {"from": "module:a.ts", "to": "module:b.ts", "type": "dependsOn", "inferred": true},
                    {"from": "module:a.ts", "to": "module:c.ts", "type": "dependsOn", "inferred": true}
                ]
            }]
        });
        let bytes = serde_json::to_vec(&bundle).unwrap();
        let written = super::confirm_loaded_edge(&bytes, "scan", "module:a.ts", "module:b.ts", "dependsOn").unwrap();
        let value: serde_json::Value = serde_json::from_slice(&written).unwrap();
        let edges = value["versions"][0]["edges"].as_array().unwrap();
        assert_eq!(edges[0]["confirmation"]["state"], "confirmed");
        assert_eq!(edges[0]["confirmation"]["sinceVersion"], "scan");
        assert_eq!(edges[0]["inferred"], true);
        assert!(edges[1].get("confirmation").is_none());
        assert!(super::confirm_loaded_edge(&written, "scan", "module:a.ts", "module:b.ts", "dependsOn").is_err());
        let path = std::env::temp_dir().join(format!("pt-confirm-{}-{}.json", std::process::id(), "one"));
        super::write_file_atomic(&path, &written).unwrap();
        let stored = std::fs::read(&path).unwrap();
        assert_eq!(stored, written);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn save_bundle_source_accepts_mixed_case_current_digest() {
        let bundle = serde_json::to_vec(&serde_json::json!({"schemaVersion":1,"versions":[]}))
            .unwrap();
        let digest = sha256_hex(&bundle);
        let state = super::ServerState::new(bundle.clone(), "read-only", None);
        let root = http_test_root("save-digest");
        let (selected, bytes) = super::save_bundle_source(
            &state,
            &root,
            Some(digest.to_ascii_uppercase()),
        )
        .unwrap();
        assert_eq!(selected, digest);
        assert_eq!(bytes, bundle);
        let _ = std::fs::remove_dir_all(root);
    }
}
