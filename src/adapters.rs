//! One-shot local import of agent transcripts, per
//! `docs/agent-integration.md`. The importer never starts or resumes an
//! agent: it reads a file the user selected and emits a deterministic
//! import report of evidence records — proposal, human approval,
//! recorded action, observed artifact change, verification.
//!
//! Records stay unlinked (`objectId` absent, id listed in `unmapped`)
//! unless an explicit sidecar mapping assigns one. Unknown event types
//! are counted and skipped; malformed lines are reported with line
//! numbers; a run that failed or was cut short is marked `partial`.
//! Reimporting the same file yields the same record ids, so nothing
//! duplicates.

use std::{
    collections::HashMap,
    fmt,
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

const MAX_EXCERPT: usize = 500;
const MAX_OBJECT_ID: usize = 128;
const MAX_LABEL: usize = 120;

#[derive(Debug)]
pub(super) struct ImportError(String);

impl fmt::Display for ImportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ImportError {}

fn fail(message: impl Into<String>) -> ImportError {
    ImportError(message.into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ImportReport {
    schema_version: u64,
    provider: &'static str,
    input: ImportInput,
    run: RunInfo,
    records: Vec<ImportRecord>,
    unmapped: Vec<String>,
    stats: ImportStats,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportInput {
    file: String,
    format: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    partial: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportRecord {
    id: String,
    kind: &'static str,
    label: String,
    excerpt: String,
    #[serde(skip_serializing_if = "NativeIds::is_empty")]
    native: NativeIds,
    source: RecordSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    artifact: Option<ArtifactRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    object_id: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeIds {
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    item_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    part_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    call_id: Option<String>,
}

impl NativeIds {
    fn is_empty(&self) -> bool {
        self.session_id.is_none()
            && self.turn_id.is_none()
            && self.item_id.is_none()
            && self.message_id.is_none()
            && self.part_id.is_none()
            && self.call_id.is_none()
    }

    fn values(&self) -> impl Iterator<Item = &str> {
        [
            self.session_id.as_deref(),
            self.turn_id.as_deref(),
            self.item_id.as_deref(),
            self.message_id.as_deref(),
            self.part_id.as_deref(),
            self.call_id.as_deref(),
        ]
        .into_iter()
        .flatten()
    }
}

#[derive(Serialize)]
struct RecordSource {
    file: String,
    line: u64,
}

#[derive(Serialize)]
struct ArtifactRef {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
}

#[derive(Serialize)]
struct ImportStats {
    lines: u64,
    records: usize,
    unknown_events: u64,
    malformed: Vec<MalformedLine>,
}

#[derive(Serialize)]
struct MalformedLine {
    line: u64,
    error: String,
}

#[derive(Debug, Clone, Copy)]
enum InputFormat {
    CodexExec,
    OpenCodeExport,
    OpenCodeRun,
}

impl InputFormat {
    fn name(self) -> &'static str {
        match self {
            Self::CodexExec => "exec-jsonl",
            Self::OpenCodeExport => "session-export",
            Self::OpenCodeRun => "run-jsonl",
        }
    }

    fn provider(self) -> &'static str {
        match self {
            Self::CodexExec => "codex",
            _ => "opencode",
        }
    }
}

/// A pending record before the deterministic id and sidecar lookup.
struct Draft {
    kind: &'static str,
    label: String,
    excerpt: String,
    native: NativeIds,
    artifact: Option<ArtifactRef>,
    line: u64,
    raw: String,
}

struct Sink {
    drafts: Vec<Draft>,
    run_id: Option<String>,
    partial: bool,
    unknown_events: u64,
    malformed: Vec<MalformedLine>,
    lines: u64,
    turn: u64,
}

impl Sink {
    fn new() -> Self {
        Self {
            drafts: Vec::new(),
            run_id: None,
            partial: false,
            unknown_events: 0,
            malformed: Vec::new(),
            lines: 0,
            turn: 0,
        }
    }

    fn push(&mut self, draft: Draft) {
        self.drafts.push(draft);
    }
}

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn label(text: &str) -> String {
    let redacted = redact(text);
    let mut chars = redacted.chars();
    let mut out = String::new();
    for c in chars.by_ref().take(MAX_LABEL) {
        out.push(c);
    }
    if chars.next().is_some() {
        out.push('…');
    }
    out
}

fn excerpt(text: &str) -> String {
    let redacted = redact(text);
    let mut chars = redacted.chars();
    let mut out = String::new();
    for c in chars.by_ref().take(MAX_EXCERPT) {
        out.push(c);
    }
    if chars.next().is_some() {
        out.push('…');
    }
    out
}

fn first_text(value: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| str_field(value, key))
        .unwrap_or_default()
        .to_owned()
}

// --- redaction ------------------------------------------------------------

fn redact_token_run(text: &str, start: usize) -> usize {
    text[start..]
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        .map(|end| start + end)
        .unwrap_or(text.len())
}

fn redact_after_marker(input: &str, marker: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find(marker) {
        let marker_end = pos + marker.len();
        out.push_str(&rest[..marker_end]);
        let run_end = redact_token_run(rest, marker_end);
        if run_end > marker_end {
            out.push_str("[redacted]");
        }
        rest = &rest[run_end..];
    }
    out.push_str(rest);
    out
}

fn redact_kv(input: &str) -> String {
    let mut out = input.to_string();
    for key in [
        "token", "api_key", "apikey", "password", "passwd", "secret", "access_key",
        "private_key", "client_secret", "authorization",
    ] {
        for sep in ["=", ":"] {
            let mut search_from = 0;
            loop {
                let Some(pos) = out[search_from..]
                    .find(&format!("{key}{sep}"))
                    .map(|p| p + search_from)
                else {
                    break;
                };
                let value_start = pos + key.len() + sep.len();
                // Keep quotes around the redacted value when present.
                let quoted = out[value_start..].starts_with('"');
                let content_start = value_start + usize::from(quoted);
                let end = out[content_start..]
                    .find(|c: char| {
                        c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | ')' | '}')
                    })
                    .map(|e| content_start + e)
                    .unwrap_or(out.len());
                if end > content_start {
                    out.replace_range(content_start..end, "[redacted]");
                }
                search_from = content_start + "[redacted]".len();
            }
        }
    }
    out
}

fn redact_path_prefix(input: &str, prefix: &str, segments: usize) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find(prefix) {
        out.push_str(&rest[..pos]);
        out.push_str(prefix);
        rest = &rest[pos + prefix.len()..];
        for _ in 0..segments {
            let end = rest.find('/').unwrap_or(rest.len());
            out.push('…');
            if end == rest.len() {
                rest = "";
            } else {
                out.push('/');
                rest = &rest[end + 1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Strip secrets and machine-specific paths from shareable text.
fn redact(input: &str) -> String {
    let mut s = input.to_string();
    // Private key blocks go first so the armor text is never excerpted.
    while let Some(start) = s.find("-----BEGIN") {
        let Some(end) = s[start..].find("-----END").map(|e| {
            s[start..][e..]
                .find("-----")
                .map(|t| start + e + t + 5)
                .unwrap_or(start + e)
        }) else {
            break;
        };
        s.replace_range(start..end, "[redacted-key]");
    }
    for marker in [
        "sk-", "ghp_", "gho_", "ghu_", "ghs_", "github_pat_", "AKIA", "xoxb-", "xoxp-",
        "xoxa-", "xoxs-", "Bearer ",
    ] {
        s = redact_after_marker(&s, marker);
    }
    s = redact_kv(&s);
    for (prefix, segments) in [
        ("/var/folders/", 2),
        ("/private/var/folders/", 2),
        ("/Users/", 1),
        ("/home/", 1),
        ("C:\\Users\\", 1),
    ] {
        s = redact_path_prefix(&s, prefix, segments);
    }
    s
}

// --- codex `exec --json` JSONL --------------------------------------------

fn codex_item_record(item: &Value, line: u64, raw: &str, turn: u64, session: Option<&str>, sink: &mut Sink) {
    let native = NativeIds {
        session_id: session.map(str::to_owned),
        turn_id: Some(format!("turn-{turn}")),
        item_id: str_field(item, "id").map(str::to_owned),
        ..NativeIds::default()
    };
    let item_type = str_field(item, "type").unwrap_or_default();
    let draft = |kind: &'static str, label_text: String, excerpt_text: String, artifact| Draft {
        kind,
        label: label(&label_text),
        excerpt: excerpt(&excerpt_text),
        native: native.clone_ids(),
        artifact,
        line,
        raw: raw.to_owned(),
    };
    match item_type {
        "reasoning" | "agent_message" | "todo_list" => {
            let text = first_text(item, &["text"]);
            sink.push(draft(
                "proposal",
                format!("{item_type}: {}", text.lines().next().unwrap_or_default()),
                text,
                None,
            ));
        }
        "command_execution" | "mcp_tool_call" | "web_search" | "collab_tool_call" => {
            let command = first_text(item, &["command", "tool", "query", "server"]);
            let status = first_text(item, &["status"]);
            let exit = item.get("exit_code").and_then(Value::as_i64);
            // Omit tool arguments and command output; keep the command and
            // its outcome only.
            let summary = format!("{command} · status {} · exit {}", status, exit.map(|e| e.to_string()).unwrap_or_else(|| "n/a".into()));
            if status == "failed" || matches!(exit, Some(code) if code != 0) {
                sink.partial = true;
            }
            sink.push(draft("recordedAction", format!("{item_type}: {command}"), summary, None));
        }
        "file_change" | "apply_patch" => {
            let changes = item
                .get("changes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if changes.is_empty() {
                sink.push(draft("observedArtifactChange", "file_change".into(), first_text(item, &["status"]), None));
            }
            for change in changes {
                let path = str_field(&change, "path").unwrap_or("unknown").to_owned();
                let kind = str_field(&change, "kind").unwrap_or("update");
                sink.push(draft(
                    "observedArtifactChange",
                    format!("{kind} {path}"),
                    format!("{kind} {path} · {}", first_text(item, &["status"])),
                    Some(ArtifactRef {
                        path,
                        revision: str_field(&change, "revision").map(str::to_owned),
                    }),
                ));
            }
        }
        "error" => {
            sink.partial = true;
            sink.push(draft(
                "recordedAction",
                "error".into(),
                first_text(item, &["message"]),
                None,
            ));
        }
        _ => sink.unknown_events += 1,
    }
}

impl NativeIds {
    fn clone_ids(&self) -> Self {
        Self {
            session_id: self.session_id.clone(),
            turn_id: self.turn_id.clone(),
            item_id: self.item_id.clone(),
            message_id: self.message_id.clone(),
            part_id: self.part_id.clone(),
            call_id: self.call_id.clone(),
        }
    }
}

fn parse_codex_exec(input: &str, sink: &mut Sink) {
    for (index, raw) in input.lines().enumerate() {
        let line = index as u64 + 1;
        sink.lines = line;
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }
        let Ok(event) = serde_json::from_str::<Value>(raw) else {
            sink.malformed.push(MalformedLine {
                line,
                error: "not a JSON object".into(),
            });
            continue;
        };
        let session = sink.run_id.as_deref().map(str::to_owned);
        match str_field(&event, "type").unwrap_or_default() {
            "thread.started" => {
                sink.run_id = str_field(&event, "thread_id").map(str::to_owned);
            }
            "turn.started" => sink.turn += 1,
            "item.completed" => {
                if let Some(item) = event.get("item") {
                    codex_item_record(item, line, raw, sink.turn, session.as_deref(), sink);
                }
            }
            "item.started" | "item.updated" | "turn.completed" | "turn.failed" => {}
            "error" => sink.partial = true,
            _ => sink.unknown_events += 1,
        }
    }
}

// --- opencode --------------------------------------------------------------

fn opencode_part_record(part: &Value, message: Option<&Value>, line: u64, raw: &str, sink: &mut Sink) {
    let role = message
        .and_then(|m| m.get("info"))
        .and_then(|i| str_field(i, "role"));
    let native = NativeIds {
        session_id: sink
            .run_id
            .clone()
            .or_else(|| str_field(part, "sessionID").map(str::to_owned)),
        message_id: message
            .and_then(|m| m.get("info"))
            .and_then(|i| str_field(i, "id"))
            .map(str::to_owned),
        part_id: str_field(part, "id").map(str::to_owned),
        call_id: str_field(part, "callID").map(str::to_owned),
        ..NativeIds::default()
    };
    let part_type = str_field(part, "type").unwrap_or_default();
    let draft = |kind: &'static str, label_text: String, excerpt_text: String, artifact| Draft {
        kind,
        label: label(&label_text),
        excerpt: excerpt(&excerpt_text),
        native: native.clone_ids(),
        artifact,
        line,
        raw: raw.to_owned(),
    };
    match part_type {
        "text" | "reasoning" => {
            let text = first_text(part, &["text"]);
            let who = if role == Some("user") { "human instruction" } else { part_type };
            sink.push(draft(
                "proposal",
                format!("{who}: {}", text.lines().next().unwrap_or_default()),
                text,
                None,
            ));
        }
        "tool" | "tool_use" | "tool_call" => {
            let tool = first_text(part, &["tool", "name"]);
            let status = part
                .get("state")
                .and_then(|s| str_field(s, "status"))
                .unwrap_or("unknown");
            // Omit tool arguments and output; keep the tool and its status.
            if status == "error" {
                sink.partial = true;
            }
            sink.push(draft(
                "recordedAction",
                format!("tool {tool}"),
                format!("{tool} · status {status}"),
                None,
            ));
        }
        "file" | "patch" => {
            let path = first_text(part, &["path", "filename", "filePath"]);
            sink.push(draft(
                "observedArtifactChange",
                format!("changed {path}"),
                format!("changed {path}"),
                Some(ArtifactRef {
                    path,
                    revision: str_field(part, "hash").map(str::to_owned),
                }),
            ));
        }
        "step-start" | "step-finish" | "snapshot" | "agent" | "subtask" => {}
        _ => sink.unknown_events += 1,
    }
}

fn parse_opencode_export(input: &str, sink: &mut Sink) -> Result<(), ImportError> {
    let export: Value =
        serde_json::from_str(input).map_err(|e| fail(format!("not a session export JSON: {e}")))?;
    sink.lines = 1;
    sink.run_id = export
        .get("info")
        .and_then(|i| str_field(i, "id"))
        .map(str::to_owned);
    let messages = export
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| fail("session export has no messages array"))?;
    for message in messages {
        let parts = message
            .get("parts")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for part in parts {
            opencode_part_record(&part, Some(message), 0, &part.to_string(), sink);
        }
    }
    Ok(())
}

fn parse_opencode_run(input: &str, sink: &mut Sink) {
    for (index, raw) in input.lines().enumerate() {
        let line = index as u64 + 1;
        sink.lines = line;
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }
        let Ok(event) = serde_json::from_str::<Value>(raw) else {
            sink.malformed.push(MalformedLine {
                line,
                error: "not a JSON object".into(),
            });
            continue;
        };
        if sink.run_id.is_none() {
            sink.run_id = str_field(&event, "sessionID").map(str::to_owned);
        }
        match str_field(&event, "type").unwrap_or_default() {
            "step_start" | "step_finish" => {}
            "text" | "reasoning" | "tool_use" | "tool_call" | "file" | "patch" => {
                if let Some(part) = event.get("part") {
                    opencode_part_record(part, None, line, raw, sink);
                }
            }
            "error" => sink.partial = true,
            _ => sink.unknown_events += 1,
        }
    }
}

// --- sidecar mapping & report assembly ------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sidecar {
    #[serde(rename = "schemaVersion")]
    schema_version: u64,
    map: HashMap<String, String>,
}

fn load_sidecar(path: &Path) -> Result<HashMap<String, String>, ImportError> {
    let bytes = fs::read(path)
        .map_err(|e| fail(format!("could not read {}: {e}", path.display())))?;
    let sidecar: Sidecar = serde_json::from_slice(&bytes)
        .map_err(|e| fail(format!("{}: not a valid mapping sidecar: {e}", path.display())))?;
    if sidecar.schema_version != 1 {
        return Err(fail(format!(
            "{}: schemaVersion must be 1",
            path.display()
        )));
    }
    for (key, value) in &sidecar.map {
        if value.is_empty() || value.chars().count() > MAX_OBJECT_ID {
            return Err(fail(format!(
                "{}: object id for {key:?} must be 1..{MAX_OBJECT_ID} characters",
                path.display()
            )));
        }
    }
    Ok(sidecar.map)
}

/// A sidecar key matches a record id (`rec:…`), a source line (`line:N`),
/// or any retained native id (item/message/part/call id, as-is).
fn mapped_object<'a>(map: &'a HashMap<String, String>, record_id: &str, line: u64, native: &NativeIds) -> Option<&'a str> {
    map.get(record_id)
        .or_else(|| map.get(&format!("line:{line}")))
        .or_else(|| native.values().find_map(|id| map.get(id)))
        .map(String::as_str)
}

fn record_id(format: &str, line: u64, raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format.as_bytes());
    hasher.update(b":");
    hasher.update(line.to_string().as_bytes());
    hasher.update(b":");
    hasher.update(raw.as_bytes());
    let hex: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("rec:{}", &hex[..16])
}

/// Import one user-selected file into an evidence record report.
/// `map_path` is an optional sidecar of record/native/line keys to object ids.
pub(super) fn import(
    format_name: &str,
    file: &Path,
    map_path: Option<&Path>,
) -> Result<ImportReport, ImportError> {
    let format = match format_name {
        "codex" => InputFormat::CodexExec,
        "opencode-export" => InputFormat::OpenCodeExport,
        "opencode-run" => InputFormat::OpenCodeRun,
        _ => {
            return Err(fail(format!(
                "unknown import format {format_name:?}; expected codex, opencode-export, or opencode-run"
            )))
        }
    };
    let input = fs::read_to_string(file)
        .map_err(|e| fail(format!("could not read {}: {e}", file.display())))?;
    let map = match map_path {
        Some(path) => load_sidecar(path)?,
        None => HashMap::new(),
    };

    let mut sink = Sink::new();
    match format {
        InputFormat::CodexExec => parse_codex_exec(&input, &mut sink),
        InputFormat::OpenCodeExport => parse_opencode_export(&input, &mut sink)?,
        InputFormat::OpenCodeRun => parse_opencode_run(&input, &mut sink),
    }

    let mut unmapped = Vec::new();
    let records = sink
        .drafts
        .into_iter()
        .map(|draft| {
            let id = record_id(format.name(), draft.line, &draft.raw);
            let object_id = mapped_object(&map, &id, draft.line, &draft.native).map(str::to_owned);
            if object_id.is_none() {
                unmapped.push(id.clone());
            }
            ImportRecord {
                id,
                kind: draft.kind,
                label: draft.label,
                excerpt: draft.excerpt,
                native: draft.native,
                source: RecordSource {
                    file: file.display().to_string(),
                    line: draft.line,
                },
                artifact: draft.artifact,
                object_id,
            }
        })
        .collect::<Vec<_>>();

    Ok(ImportReport {
        schema_version: 1,
        provider: format.provider(),
        input: ImportInput {
            file: file.display().to_string(),
            format: format.name(),
        },
        run: RunInfo {
            id: sink.run_id,
            partial: sink.partial,
        },
        stats: ImportStats {
            lines: sink.lines,
            records: records.len(),
            unknown_events: sink.unknown_events,
            malformed: sink.malformed,
        },
        records,
        unmapped,
    })
}

// --- CLI ------------------------------------------------------------------

/// `preview-provenance import <provider> [format] <file> [--map sidecar.json]`
pub(super) fn run(args: &[std::ffi::OsString]) -> Result<(), ImportError> {
    let mut positional: Vec<String> = Vec::new();
    let mut map_path: Option<PathBuf> = None;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        let arg = arg.to_str().ok_or_else(|| fail("import arguments must be UTF-8"))?;
        if arg == "--map" {
            let value = iter
                .next()
                .and_then(|v| v.to_str())
                .ok_or_else(|| fail("--map expects a sidecar JSON path"))?;
            map_path = Some(PathBuf::from(value));
        } else {
            positional.push(arg.to_owned());
        }
    }
    let (format, file) = match positional.as_slice() {
        [provider, file] if provider == "codex" => ("codex", file.as_str()),
        [provider, format, file] if provider == "opencode" && (format == "export" || format == "run") => {
            (if format == &"export" { "opencode-export" } else { "opencode-run" }, file.as_str())
        }
        _ => {
            return Err(fail(
                "usage: import codex <run.jsonl> | import opencode export <session.json> | import opencode run <run.jsonl> [--map sidecar.json]",
            ))
        }
    };
    let report = import(format, Path::new(file), map_path.as_deref())?;
    println!(
        "{}",
        serde_json::to_string_pretty(&report).map_err(|e| fail(e.to_string()))?
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("examples/adapters")
            .join(name)
    }

    fn report(format: &str, name: &str, map: Option<&str>) -> ImportReport {
        let sidecar = map.map(fixture);
        import(format, &fixture(name), sidecar.as_deref()).unwrap()
    }

    #[test]
    fn codex_import_shapes_records_and_flags() {
        let report = report("codex", "codex-exec.jsonl", None);
        assert_eq!(report.provider, "codex");
        assert_eq!(report.run.id.as_deref(), Some("thr_9f8e7d6c5b"));
        assert!(report.run.partial, "failed command + error event mark the run partial");
        assert_eq!(report.stats.unknown_events, 1);
        assert_eq!(report.stats.malformed.len(), 1);
        assert_eq!(report.stats.malformed[0].line, 9);
        assert_eq!(report.records.len(), report.stats.records);

        let kinds: Vec<_> = report.records.iter().map(|r| r.kind).collect();
        assert!(kinds.iter().filter(|k| **k == "proposal").count() == 3);
        assert!(kinds.iter().filter(|k| **k == "recordedAction").count() == 2);
        assert!(kinds.iter().filter(|k| **k == "observedArtifactChange").count() == 2);
        assert_eq!(report.records.len(), 7);

        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("sk-live9876543210fedcba"), "secret must be redacted");
        assert!(!json.contains("/Users/alice"), "machine path must be redacted");
        // Tool arguments and command output never enter the excerpt.
        assert!(!json.contains("ghp_abcdefghij"), "command output stays out");
        assert!(json.contains("rec:"));
        // Missing native ids are absent, not invented.
        let missing = report.records.iter().find(|r| r.native.item_id.is_none()).unwrap();
        assert!(missing.native.session_id.is_some() || missing.label.contains("agent_message"));
        // Everything unmapped without a sidecar.
        assert_eq!(report.unmapped.len(), report.records.len());
    }

    #[test]
    fn codex_sidecar_maps_only_named_records() {
        let report = report("codex", "codex-exec.jsonl", Some("map.json"));
        let linked: Vec<_> = report.records.iter().filter(|r| r.object_id.is_some()).collect();
        // item_3 produced two artifact records; both carry the same mapping.
        assert_eq!(linked.len(), 2);
        assert!(linked.iter().all(|r| r.object_id.as_deref() == Some("target:orders")));
        assert_eq!(report.unmapped.len(), report.records.len() - 2);
    }

    #[test]
    fn import_is_deterministic() {
        let a = report("codex", "codex-exec.jsonl", None);
        let b = report("codex", "codex-exec.jsonl", None);
        assert_eq!(
            serde_json::to_string(&a.records).unwrap(),
            serde_json::to_string(&b.records).unwrap()
        );
    }

    #[test]
    fn opencode_export_import() {
        let report = report("opencode-export", "opencode-export.json", None);
        assert_eq!(report.run.id.as_deref(), Some("ses_abcd1234"));
        assert!(report.run.partial, "error-state tool marks the run partial");
        assert_eq!(report.stats.unknown_events, 1); // widget part
        assert_eq!(report.stats.records, 5);
        assert!(report.records.iter().any(|r| r.kind == "proposal" && r.label.contains("human instruction")));
        assert!(report.records.iter().any(|r| r.artifact.as_ref().is_some_and(|a| a.path == "src/Submit.tsx")));
        assert!(report.records.iter().all(|r| r.native.message_id.is_some()));
    }

    #[test]
    fn opencode_run_import() {
        let report = report("opencode-run", "opencode-run.jsonl", None);
        assert_eq!(report.run.id.as_deref(), Some("ses_run_1"));
        assert!(report.run.partial);
        assert_eq!(report.stats.unknown_events, 1);
        assert_eq!(report.stats.malformed.len(), 1);
        assert_eq!(report.stats.records, 3);
        assert!(report.records.iter().any(|r| r.kind == "observedArtifactChange"));
    }
}
