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
    collections::{BTreeSet, HashMap},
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
    #[serde(skip_serializing_if = "Option::is_none")]
    mapping: Option<ImportMapping>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MappingMatch {
    key: String,
    kind: &'static str,
    object_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MappingTarget {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bundle_sha256: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportMapping {
    object_id: String,
    basis: MappingMatch,
    candidates: Vec<MappingMatch>,
    conflicts: Vec<MappingMatch>,
    target: MappingTarget,
    confirmation: &'static str,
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

    /// Per-record ids only — `session_id` is left out because a
    /// sidecar key on it maps the whole run and must rank last.
    fn values(&self) -> impl Iterator<Item = &str> {
        [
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
    ClaudeCode,
    Devin,
}

impl InputFormat {
    fn name(self) -> &'static str {
        match self {
            Self::CodexExec => "exec-jsonl",
            Self::OpenCodeExport => "session-export",
            Self::OpenCodeRun => "run-jsonl",
            Self::ClaudeCode => "transcript-jsonl",
            Self::Devin => "session-events",
        }
    }

    fn provider(self) -> &'static str {
        match self {
            Self::CodexExec => "codex",
            Self::OpenCodeExport | Self::OpenCodeRun => "opencode",
            Self::ClaudeCode => "claudecode",
            Self::Devin => "devin",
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
    /// Extra hash input so several records from one event line
    /// (e.g. a multi-file patch) still get distinct deterministic ids.
    salt: String,
    /// The rec-id the original importer release would have minted, when
    /// the scheme changed since (salt-in-place-of-raw, uncapped raw);
    /// sidecars written against it still resolve through this alias.
    legacy_id: Option<String>,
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

/// Byte-wise ASCII case-insensitive search — unlike `to_lowercase()`,
/// byte offsets stay valid for the original string no matter how
/// Unicode characters around the key map under lowercasing.
fn find_ascii_ci(haystack: &str, needle: &str, from: usize) -> Option<usize> {
    let hay = haystack.as_bytes();
    let needle = needle.as_bytes();
    (from.min(hay.len())..hay.len()).find(|&i| {
        hay.get(i..i + needle.len())
            .is_some_and(|window| window.eq_ignore_ascii_case(needle))
    })
}

const CREDENTIAL_KEYS: [&str; 10] = [
    "token", "api_key", "apikey", "password", "passwd", "secret", "access_key",
    "private_key", "client_secret", "authorization",
];

/// Whether `pos` starts an `ident=`/`ident:` assignment. Used inside a
/// quoted credential value, where assignment-like text must be skipped
/// whole rather than treated as the value's end.
fn assignment_at(s: &str, pos: usize) -> bool {
    let bytes = s.as_bytes();
    let mut m = pos;
    while m < bytes.len()
        && (bytes[m].is_ascii_alphanumeric() || matches!(bytes[m], b'_' | b'-'))
    {
        m += 1;
    }
    if m == pos {
        return false;
    }
    if m < bytes.len() && matches!(bytes[m], b'"' | b'\'') {
        m += 1;
    }
    while m < bytes.len() && matches!(bytes[m], b' ' | b'\t') {
        m += 1;
    }
    m < bytes.len() && matches!(bytes[m], b'=' | b':')
}

/// What the ambiguous quote byte inside an enclosing-quoted value is.
enum QuoteRole {
    /// It closes the value — what follows reads as prose.
    Closer,
    /// It opens an inner quoted span; the index given sits past its
    /// closer (or end of text when unterminated).
    Pair(usize),
    /// It precedes a nested credential `key="..."`; rescan from the
    /// key index so the whole pair is hidden.
    Nested(usize),
}

/// Decide the role of the `enclosing` quote byte at `j` inside a
/// quoted credential value: a `key="`-shaped pair or a spaced
/// `word "quoted"` phrase after it is prose unless the word is a
/// credential; sentence punctuation followed by a boundary is prose;
/// a matching quote later means the byte could pair; and without one,
/// whitespace/end of text is prose while anything else may be secret.
fn quote_role(s: &str, j: usize, last: usize) -> QuoteRole {
    const END_PUNCT: &[u8] = b".!?";
    const MID_PUNCT: &[u8] = b",;)}]";
    let bytes = s.as_bytes();
    // A quote after a credential's `=`/`:` opens that credential's
    // value — it is never the enclosing closer, so the prose shapes
    // below do not apply: `password="leak " tail` must not read
    // `leak "x"` as prose quoting and `password=", x "y` must not
    // read the comma as clause prose. A non-credential's `= "`, by
    // contrast, may well be the closer (`v = " and "retry"`).
    let mut p = j;
    while p > 0 && matches!(bytes[p - 1], b' ' | b'\t') {
        p -= 1;
    }
    let preceded_by_cred_sep = if p > 0 && matches!(bytes[p - 1], b'=' | b':') {
        p -= 1;
        while p > 0 && matches!(bytes[p - 1], b' ' | b'\t') {
            p -= 1;
        }
        let key_end = p;
        while p > 0
            && (bytes[p - 1].is_ascii_alphanumeric() || matches!(bytes[p - 1], b'_' | b'-'))
        {
            p -= 1;
        }
        key_end > p
            && CREDENTIAL_KEYS.contains(&s[p..key_end].to_ascii_lowercase().as_str())
    } else {
        false
    };
    let mut k = j + 1;
    while k < bytes.len() && matches!(bytes[k], b' ' | b'\t') {
        k += 1;
    }
    let key_start = k;
    while k < bytes.len()
        && (bytes[k].is_ascii_alphanumeric() || matches!(bytes[k], b'_' | b'-'))
    {
        k += 1;
    }
    let key_end = k;
    while k < bytes.len() && matches!(bytes[k], b' ' | b'\t') {
        k += 1;
    }
    if key_end > key_start && k < bytes.len() && !preceded_by_cred_sep {
        let cred = CREDENTIAL_KEYS.contains(&s[key_start..key_end].to_ascii_lowercase().as_str());
        if matches!(bytes[k], b'=' | b':') {
            // `key=`/`key:` followed by a quote: a prose pair unless
            // the key is itself a credential, whose pair is hidden
            // whole.
            k += 1;
            while k < bytes.len() && matches!(bytes[k], b' ' | b'\t') {
                k += 1;
            }
            if k < bytes.len() && matches!(bytes[k], b'"' | b'\'') {
                return if cred { QuoteRole::Nested(key_start) } else { QuoteRole::Closer };
            }
        } else if k > key_end && matches!(bytes[k], b'"' | b'\'') {
            // `word "quoted"` (with a space) is prose quoting for
            // ordinary words; a bare credential name still starts a
            // pair that must be hidden.
            return if cred { QuoteRole::Nested(key_start) } else { QuoteRole::Closer };
        }
    }
    // `.!?` end a sentence: prose when whitespace, more punctuation,
    // or the end of text follows. Stuck to other content they may be
    // secret (`.env`), so they still pair.
    if !preceded_by_cred_sep {
        if let Some(c) = s[j + 1..].chars().next() {
            if c.is_ascii() && END_PUNCT.contains(&(c as u8)) {
                match s[j + 1 + c.len_utf8()..].chars().next() {
                    None => return QuoteRole::Closer,
                    Some(n)
                        if n.is_whitespace()
                            || (n.is_ascii()
                                && (END_PUNCT.contains(&(n as u8))
                                    || MID_PUNCT.contains(&(n as u8)))) =>
                    {
                        return QuoteRole::Closer;
                    }
                    Some(_) => {}
                }
            }
        }
    }
    if j < last {
        // A matching quote exists later — this byte could pair.
        return QuoteRole::Pair(pair_end(s, j).unwrap_or(s.len()));
    }
    match s[j + 1..].chars().next() {
        None => QuoteRole::Closer,
        // A credential's opener at the last quote can only be the
        // value's start — whatever follows it stays hidden.
        Some(_) if preceded_by_cred_sep => QuoteRole::Pair(s.len()),
        Some(c) if c.is_whitespace() => QuoteRole::Closer,
        // Mid-sentence punctuation at the very end is prose too, but
        // only at a boundary — `,leak` may still be secret.
        Some(c) if c.is_ascii() && MID_PUNCT.contains(&(c as u8)) => {
            match s[j + 1 + c.len_utf8()..].chars().next() {
                None => QuoteRole::Closer,
                Some(n) if n.is_whitespace() => QuoteRole::Closer,
                Some(n)
                    if n.is_ascii()
                        && (END_PUNCT.contains(&(n as u8))
                            || MID_PUNCT.contains(&(n as u8))) =>
                {
                    QuoteRole::Closer
                }
                Some(_) => QuoteRole::Pair(s.len()),
            }
        }
        Some(_) => QuoteRole::Pair(s.len()),
    }
}

/// Index of the closing byte of the quoted span opened at `j` —
/// landing on it lets an enclosing scan reuse it as its own closer —
/// or None when the span never closes.
fn pair_end(s: &str, j: usize) -> Option<usize> {
    let q = s.as_bytes()[j] as char;
    s[j + 1..].find(q).map(|o| j + 1 + o)
}

/// Advance past an assignment that starts at `pos` (key, separator,
/// value); the caller has already confirmed `assignment_at(pos)`.
/// `enclosing` is the quote of the value this scan runs inside: a
/// matching byte is its closer only when what follows reads as prose
/// (`foo=" tail`, `foo="msg="ok"`); when it may open an inner quoted
/// secret (`password="leak"`, `password=",x"`, `password="key=v"`) the
/// pair is consumed so nothing escapes. Nested credential pairs are
/// iterated, not recursed — consecutive pairs can't grow the stack.
fn skip_assignment(s: &str, pos: usize, enclosing: u8) -> usize {
    let bytes = s.as_bytes();
    let mut j = pos;
    let last = bytes.iter().rposition(|&b| b == enclosing).unwrap_or(0);
    'outer: loop {
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'_' | b'-'))
        {
            j += 1;
        }
        if j < bytes.len() && matches!(bytes[j], b'"' | b'\'') {
            j += 1;
        }
        while j < bytes.len() && matches!(bytes[j], b' ' | b'\t') {
            j += 1;
        }
        if j < bytes.len() && matches!(bytes[j], b'=' | b':') {
            j += 1;
        }
        while j < bytes.len() && matches!(bytes[j], b' ' | b'\t') {
            j += 1;
        }
        while j < bytes.len() {
            let b = bytes[j];
            if !matches!(b, b'"' | b'\'') {
                // Fast-forward to the next quote byte instead of
                // stepping every char — plain content can only hide.
                match s[j..].find(&['"', '\''][..]) {
                    Some(o) => j += o,
                    None => {
                        j = s.len();
                        break;
                    }
                }
                continue;
            }
            if b != enclosing {
                // An other-type quote can't close the value; consume
                // the pair when it closes. When it never closes, an
                // apostrophe inside a word (it's, don't) is prose and
                // skipped — but one at a boundary may open a truncated
                // secret, like a lone double-quote, so it hides to the
                // end rather than let a later quote end redaction.
                let contraction = b == b'\''
                    && s[..j]
                        .chars()
                        .next_back()
                        .is_some_and(|c| c.is_alphanumeric())
                    && s[j + 1..]
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_alphabetic());
                j = match pair_end(s, j) {
                    Some(end) => end,
                    None if contraction => j + 1,
                    None => s.len(),
                };
                continue;
            }
            match quote_role(s, j, last) {
                QuoteRole::Closer => break 'outer,
                QuoteRole::Pair(end) => j = end,
                QuoteRole::Nested(key) => {
                    j = key;
                    continue 'outer;
                }
            }
        }
        break 'outer;
    }
    j
}

fn redact_kv(input: &str) -> String {
    let mut out = input.to_string();
    for key in CREDENTIAL_KEYS {
        let mut from = 0usize;
        while let Some(pos) = find_ascii_ci(&out, key, from) {
            let mut j = pos + key.len();
            // Tolerate a closing quote, spaces, then '=' or ':', then spaces.
            let bytes = out.as_bytes();
            if j < out.len() && matches!(bytes[j], b'"' | b'\'') {
                j += 1;
            }
            while j < out.len() && matches!(bytes[j], b' ' | b'\t') {
                j += 1;
            }
            if j >= out.len() || !matches!(bytes[j], b'=' | b':') {
                from = pos + key.len();
                continue;
            }
            j += 1;
            while j < out.len() && matches!(bytes[j], b' ' | b'\t') {
                j += 1;
            }
            let quote = if j < out.len() && matches!(bytes[j], b'"' | b'\'') {
                let q = bytes[j];
                j += 1;
                Some(q)
            } else {
                None
            };
            let start = j;
            // Walk whole chars: a byte-level whitespace check would stop
            // mid-codepoint (e.g. at the second byte of 'à') and the
            // replace_range would panic on the non-boundary index.
            // A quoted value ends at its closing quote — whitespace
            // inside the quotes is part of the secret, not a boundary.
            while j < out.len() {
                let c = out[j..].chars().next().unwrap();
                let end = if let Some(q) = quote {
                    c == q as char
                } else {
                    matches!(c, '"' | '\'' | ',' | ';' | ')' | '}') || c.is_whitespace()
                };
                if end {
                    break;
                }
                // Inside a quoted value an assignment may be literal
                // content or the start of a following credential whose
                // quote would prematurely close ours. Either way the
                // safe move is to consume the whole assignment and keep
                // looking for our closing quote: nothing escapes the
                // redacted span. Only test at a key boundary — a key
                // can't start mid-run, and probing every byte turns a
                // long alphanumeric run quadratic.
                let boundary = j == start
                    || !matches!(out.as_bytes()[j - 1], b'0'..=b'9' | b'a'..=b'z' | b'A'..=b'Z' | b'_' | b'-');
                if boundary && assignment_at(&out, j) {
                    if let Some(q) = quote {
                        j = skip_assignment(&out, j, q);
                        continue;
                    }
                }
                j += c.len_utf8();
            }
            // Always splice the replacement — including an empty value —
            // so the cursor never runs past the string.
            out.replace_range(start..j, "[redacted]");
            from = start + "[redacted]".len();
        }
    }
    out
}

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

fn redact_path_prefix(input: &str, prefix: &str, separator: char, segments: usize) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find(prefix) {
        out.push_str(&rest[..pos]);
        out.push_str(prefix);
        rest = &rest[pos + prefix.len()..];
        for _ in 0..segments {
            // A segment ends at the next path separator — or at any
            // whitespace/quote, so prose after the path survives.
            let end = rest
                .find(|c: char| c == separator || c.is_whitespace() || matches!(c, '"' | '\''))
                .unwrap_or(rest.len());
            out.push('…');
            if end < rest.len() && rest.as_bytes()[end] == separator as u8 {
                out.push(separator);
                rest = &rest[end + 1..];
            } else {
                // Keep scanning the tail: a later path with the same
                // prefix still holds an account name worth hiding.
                rest = &rest[end..];
                break;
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
        // A header without a footer still hides everything after it —
        // truncated armor is as sensitive as a complete key.
        let end = s[start..].find("-----END").map_or(s.len(), |e| {
            s[start..][e..]
                .find("-----")
                .map(|t| start + e + t + 5)
                .unwrap_or(start + e)
        });
        s.replace_range(start..end, "[redacted-key]");
    }
    for marker in [
        "sk-", "ghp_", "gho_", "ghu_", "ghs_", "github_pat_", "AKIA", "xoxb-", "xoxp-",
        "xoxa-", "xoxs-", "Bearer ",
    ] {
        s = redact_after_marker(&s, marker);
    }
    s = redact_kv(&s);
    for (prefix, separator, segments) in [
        ("/var/folders/", '/', 2),
        ("/private/var/folders/", '/', 2),
        ("/Users/", '/', 1),
        ("/home/", '/', 1),
        ("C:\\Users\\", '\\', 1),
    ] {
        s = redact_path_prefix(&s, prefix, separator, segments);
    }
    s
}

// --- codex `exec --json` JSONL --------------------------------------------

fn codex_item_record(item: &Value, line: u64, raw: &str, turn: u64, session: Option<&str>, sink: &mut Sink) {
    let compacted = compact_raw(raw);
    let native = NativeIds {
        session_id: session.map(str::to_owned),
        turn_id: Some(format!("turn-{turn}")),
        item_id: str_field(item, "id").map(str::to_owned),
        ..NativeIds::default()
    };
    let item_type = str_field(item, "type").unwrap_or_default();
    let item_key = str_field(item, "id").unwrap_or("");
    // A salted draft is one of several records for one event (a
    // multi-file patch): keep a compact raw so N files do not retain
    // N copies of the whole event for id generation.
    let draft = |kind: &'static str, label_text: String, excerpt_text: String, artifact, salt: &str| Draft {
        kind,
        label: label(&label_text),
        excerpt: excerpt(&excerpt_text),
        native: native.clone_ids(),
        artifact,
        line,
        // The raw event text always feeds the id hash — salt only
        // disambiguates records carved from the same line. The text is
        // capped so a single giant event (a multi-thousand-file patch)
        // cannot multiply memory per record.
        raw: compacted.clone(),
        salt: salt.to_owned(),
        legacy_id: legacy_id("exec-jsonl", line, raw, salt),
    };
    match item_type {
        "reasoning" | "agent_message" | "todo_list" => {
            // todo_list carries the plan in `items`, not top-level `text`.
            let text = item
                .get("items")
                .and_then(Value::as_array)
                .filter(|items| !items.is_empty())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|entry| str_field(entry, "text"))
                        .collect::<Vec<_>>()
                        .join("; ")
                })
                .filter(|joined| !joined.is_empty())
                .unwrap_or_else(|| first_text(item, &["text"]));
            sink.push(draft(
                "proposal",
                format!("{item_type}: {}", text.lines().next().unwrap_or_default()),
                text,
                None,
                "",
            ));
        }
        "command_execution" | "mcp_tool_call" | "web_search" | "collab_tool_call" => {
            // Omit tool arguments and command output entirely: keep the
            // program/tool name and the outcome only — arguments and
            // queries were never meant to leave the transcript.
            let name = first_text(item, &["tool", "server"]);
            let command = first_text(item, &["command"]);
            let program = command.split_whitespace().next().unwrap_or("");
            let display = if !name.is_empty() {
                name
            } else if !program.is_empty() {
                program.to_owned()
            } else {
                item_type.to_owned()
            };
            let status = first_text(item, &["status"]);
            let exit = item.get("exit_code").and_then(Value::as_i64);
            let summary = format!("{display} · status {} · exit {}", status, exit.map(|e| e.to_string()).unwrap_or_else(|| "n/a".into()));
            if status == "failed" || matches!(exit, Some(code) if code != 0) {
                sink.partial = true;
            }
            sink.push(draft("recordedAction", format!("{item_type}: {display}"), summary, None, ""));
        }
        "file_change" | "apply_patch" => {
            let status = first_text(item, &["status"]);
            if status == "failed" {
                // The changes list describes the attempt, not what applied.
                sink.partial = true;
                sink.push(draft(
                    "recordedAction",
                    format!("{item_type}: failed"),
                    format!("{item_type} · status failed"),
                    None,
                    "",
                ));
                return;
            }
            let changes = item
                .get("changes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if changes.is_empty() {
                sink.push(draft("observedArtifactChange", "file_change".into(), status, None, ""));
            }
            for change in changes {
                let path = str_field(&change, "path").unwrap_or("unknown").to_owned();
                let kind = str_field(&change, "kind").unwrap_or("update");
                sink.push(draft(
                    "observedArtifactChange",
                    format!("{kind} {path}"),
                    format!("{kind} {path} · {}", first_text(item, &["status"])),
                    Some(ArtifactRef {
                        path: redact(&path),
                        revision: str_field(&change, "revision").map(str::to_owned),
                    }),
                    &format!("{item_key}:{path}"),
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
                "",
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
    let mut open_turn = false;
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
            "turn.started" => {
                sink.turn += 1;
                open_turn = true;
            }
            "item.completed" => {
                if let Some(item) = event.get("item") {
                    codex_item_record(item, line, raw, sink.turn, session.as_deref(), sink);
                }
            }
            "item.started" | "item.updated" | "turn.completed" => open_turn = false,
            "turn.failed" => {
                open_turn = false;
                sink.partial = true;
            }
            "error" => sink.partial = true,
            _ => sink.unknown_events += 1,
        }
    }
    // A turn that never got a terminal event was cut short — mark it.
    if open_turn {
        sink.partial = true;
    }
}

// --- opencode --------------------------------------------------------------

fn opencode_part_record(part: &Value, message: Option<&Value>, line: u64, raw: &str, format: &'static str, sink: &mut Sink) {
    let compacted = compact_raw(raw);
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
            .or_else(|| str_field(part, "messageID"))
            .map(str::to_owned),
        part_id: str_field(part, "id").map(str::to_owned),
        call_id: str_field(part, "callID").map(str::to_owned),
        ..NativeIds::default()
    };
    let part_type = str_field(part, "type").unwrap_or_default();
    // Same as the codex importer: salted drafts keep a compact raw.
    let draft = |kind: &'static str, label_text: String, excerpt_text: String, artifact, salt: &str| Draft {
        kind,
        label: label(&label_text),
        excerpt: excerpt(&excerpt_text),
        native: native.clone_ids(),
        artifact,
        line,
        // The raw event text always feeds the id hash — salt only
        // disambiguates records carved from the same line. The text is
        // capped so a single giant event (a multi-thousand-file patch)
        // cannot multiply memory per record.
        raw: compacted.clone(),
        salt: salt.to_owned(),
        legacy_id: legacy_id(format, line, raw, salt),
    };
    match part_type {
        "text" => {
            let text = first_text(part, &["text"]);
            let who = if role == Some("user") { "human instruction" } else { part_type };
            sink.push(draft(
                "proposal",
                format!("{who}: {}", text.lines().next().unwrap_or_default()),
                text,
                None,
                "",
            ));
        }
        // OpenCode keeps private reasoning in exports — it is context the
        // agent never displayed, so it must not leave the transcript.
        "reasoning" => {}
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
                "",
            ));
        }
        // A `file` part is an attachment the user shared, not an edit.
        "file" => {}
        "patch" => {
            // OpenCode lists every patched path under `files`. The salt
            // includes the part id so two patches on the same path and
            // line still mint distinct rec ids.
            let part_key = str_field(part, "id").unwrap_or("");
            let paths: Vec<String> = part
                .get("files")
                .and_then(Value::as_array)
                .map(|files| {
                    files
                        .iter()
                        .filter_map(|f| str_field(f, "path").or_else(|| f.as_str()))
                        .map(str::to_owned)
                        .collect()
                })
                .filter(|paths: &Vec<String>| !paths.is_empty())
                .unwrap_or_else(|| vec![first_text(part, &["path", "filename", "filePath"])]);
            for path in paths {
                sink.push(draft(
                    "observedArtifactChange",
                    format!("changed {path}"),
                    format!("changed {path}"),
                    Some(ArtifactRef {
                        path: redact(&path),
                        revision: str_field(part, "hash").map(str::to_owned),
                    }),
                    &format!("{part_key}:{path}"),
                ));
            }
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
        // An assistant error stored in message metadata means the run
        // did not finish cleanly.
        if message
            .get("info")
            .and_then(|i| i.get("error"))
            .is_some()
        {
            sink.partial = true;
        }
        let parts = message
            .get("parts")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for part in parts {
            // Locate the part's own line so `line:N` sidecar keys work.
            let part_line = str_field(&part, "id")
                .and_then(|id| {
                    input
                        .lines()
                        .position(|l| l.contains(&format!("\"{id}\"")))
                        .map(|p| p as u64 + 1)
                })
                .unwrap_or(0);
            let raw = part.to_string();
            opencode_part_record(&part, Some(message), part_line, &raw, "session-export", sink);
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
            "step_start" | "step_finish" | "reasoning" | "file" => {}
            "text" | "tool_use" | "tool_call" | "patch" => {
                if let Some(part) = event.get("part") {
                    opencode_part_record(part, None, line, raw, "run-jsonl", sink);
                }
            }
            "error" => sink.partial = true,
            _ => sink.unknown_events += 1,
        }
    }
}

// --- claude code transcript JSONL ------------------------------------------

fn claudecode_entry_record(
    entry: &Value,
    line: u64,
    raw: &str,
    failed_calls: &std::collections::HashSet<String>,
    sink: &mut Sink,
) {
    let compacted = compact_raw(raw);
    let native = NativeIds {
        session_id: str_field(entry, "sessionId").map(str::to_owned),
        message_id: str_field(entry, "uuid").map(str::to_owned),
        ..NativeIds::default()
    };
    if entry
        .get("isApiErrorMessage")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        sink.partial = true;
    }
    let draft = |kind: &'static str, label_text: String, excerpt_text: String, artifact, extra: NativeIds, salt: &str| Draft {
        kind,
        label: label(&label_text),
        excerpt: excerpt(&excerpt_text),
        native: NativeIds {
            session_id: native.session_id.clone(),
            message_id: native.message_id.clone(),
            ..extra
        },
        artifact,
        line,
        // The raw event text always feeds the id hash — salt only
        // disambiguates records carved from the same line. The text is
        // capped so a single giant event (a multi-thousand-file patch)
        // cannot multiply memory per record.
        raw: compacted.clone(),
        salt: salt.to_owned(),
        legacy_id: legacy_id("transcript-jsonl", line, raw, salt),
    };
    let message = match entry.get("message") {
        Some(m) => m,
        None => {
            // Known envelope rows without a message payload.
            match str_field(entry, "type").unwrap_or_default() {
                "summary" | "system" | "file-history-snapshot" | "queue-operation" | "progress" => {}
                _ => sink.unknown_events += 1,
            }
            return;
        }
    };
    let role = str_field(message, "role").unwrap_or_default();
    match message.get("content") {
        Some(Value::String(text)) => {
            let who = if role == "user" { "human instruction" } else { role };
            sink.push(draft(
                "proposal",
                format!("{who}: {}", text.lines().next().unwrap_or_default()),
                text.clone(),
                None,
                NativeIds::default(),
                "",
            ));
        }
        Some(Value::Array(blocks)) => {
            for (index, block) in blocks.iter().enumerate() {
                // Several blocks on one line need a salt to mint
                // distinct rec ids.
                let salt = format!("b{index}");
                match str_field(block, "type").unwrap_or_default() {
                    "text" => {
                        let text = first_text(block, &["text"]);
                        let who = if role == "user" { "human instruction" } else { role };
                        sink.push(draft(
                            "proposal",
                            format!("{who}: {}", text.lines().next().unwrap_or_default()),
                            text,
                            None,
                            NativeIds::default(),
                            &salt,
                        ));
                    }
                    "tool_use" | "tool_call" => {
                        let tool = first_text(block, &["name", "tool"]);
                        let call_id = str_field(block, "id");
                        // Edit/Write tool calls carry the touched path in
                        // input.file_path — arguments stay out of the report,
                        // only the artifact link is kept.
                        let file_path = block
                            .get("input")
                            .and_then(|i| {
                                ["file_path", "filePath", "path", "notebook_path"]
                                    .iter()
                                    .find_map(|k| str_field(i, k))
                            });
                        let failed = call_id.is_some_and(|id| failed_calls.contains(id));
                        if failed {
                            sink.partial = true;
                        }
                        let native_extra = NativeIds {
                            call_id: call_id.map(str::to_owned),
                            ..NativeIds::default()
                        };
                        let file_path = file_path.filter(|_| {
                            matches!(
                                tool.as_str(),
                                "Edit" | "Write" | "MultiEdit" | "NotebookEdit"
                            ) && !failed
                        });
                        if let Some(path) = file_path {
                            let path = path.to_owned();
                            sink.push(draft(
                                "observedArtifactChange",
                                format!("changed {path}"),
                                format!("{tool} {path}"),
                                Some(ArtifactRef {
                                    path: redact(&path),
                                    revision: None,
                                }),
                                native_extra,
                                &salt,
                            ));
                        } else {
                            // Omit tool arguments and output; keep the tool name only.
                            let suffix = if failed { " · failed" } else { "" };
                            sink.push(draft(
                                "recordedAction",
                                format!("tool {tool}{suffix}"),
                                format!("{tool}{suffix}"),
                                None,
                                native_extra,
                                &salt,
                            ));
                        }
                    }
                    // Tool output belongs to the transcript, not the report.
                    "tool_result" | "thinking" | "redacted_thinking" => {}
                    _ => sink.unknown_events += 1,
                }
            }
        }
        _ => {}
    }
}

fn parse_claudecode(input: &str, sink: &mut Sink) {
    // A tool_use's failure only surfaces in a later entry's tool_result,
    // so collect the failed call ids in a first pass.
    let mut failed_calls = std::collections::HashSet::new();
    for raw in input.lines() {
        if let Ok(entry) = serde_json::from_str::<Value>(raw.trim()) {
            let blocks = entry
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(Value::as_array);
            for block in blocks.into_iter().flatten() {
                let errored = block
                    .get("is_error")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if str_field(block, "type") == Some("tool_result") && errored {
                    if let Some(id) = str_field(block, "tool_use_id") {
                        failed_calls.insert(id.to_owned());
                    }
                }
            }
        }
    }
    for (index, raw) in input.lines().enumerate() {
        let line = index as u64 + 1;
        sink.lines = line;
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(raw) else {
            sink.malformed.push(MalformedLine {
                line,
                error: "not a JSON object".into(),
            });
            continue;
        };
        if sink.run_id.is_none() {
            sink.run_id = str_field(&entry, "sessionId").map(str::to_owned);
        }
        claudecode_entry_record(&entry, line, raw, &failed_calls, sink);
    }
}

// --- devin session events ----------------------------------------------------

fn devin_event_record(event: &Value, line: u64, raw: &str, salt: &str, sink: &mut Sink) {
    let compacted = compact_raw(raw);
    if sink.run_id.is_none() {
        sink.run_id = ["session_id", "sessionId", "session", "devin_id"]
            .iter()
            .find_map(|k| str_field(event, k))
            .map(str::to_owned);
    }
    let native = NativeIds {
        session_id: sink.run_id.clone(),
        message_id: ["message_id", "event_id", "id"]
            .iter()
            .find_map(|k| str_field(event, k))
            .map(str::to_owned),
        ..NativeIds::default()
    };
    let draft = |kind: &'static str, label_text: String, excerpt_text: String, artifact| Draft {
        kind,
        label: label(&label_text),
        excerpt: excerpt(&excerpt_text),
        native: native.clone_ids(),
        artifact,
        line,
        raw: compacted.clone(),
        salt: salt.to_owned(),
        legacy_id: legacy_id("session-events", line, raw, salt),
    };
    let status = first_text(event, &["status", "state"]);
    let failed = matches!(status.as_str(), "error" | "failed");
    if failed {
        sink.partial = true;
    }
    let ty = str_field(event, "type")
        .or_else(|| str_field(event, "kind"))
        .unwrap_or_default();
    match ty {
        "message" | "user_message" | "assistant_message" | "devin_message" | "user_input" => {
            let text = first_text(event, &["text", "content", "message", "body", "prompt"]);
            let role = first_text(event, &["role", "source", "author"]);
            // The event type also carries authorship: user_message /
            // user_input mean a human wrote it without needing a role.
            let who = if matches!(role.as_str(), "user" | "human")
                || matches!(ty, "user_message" | "user_input")
            {
                "human instruction"
            } else {
                "message"
            };
            sink.push(draft(
                "proposal",
                format!("{who}: {}", text.lines().next().unwrap_or_default()),
                text,
                None,
            ));
        }
        "tool_call" | "tool_use" | "tool" | "command" | "exec" => {
            // Only the tool/program name — never arguments or output.
            let command = first_text(event, &["command"]);
            let name = first_text(event, &["tool", "name", "tool_name"]);
            let display = if !name.is_empty() {
                name
            } else if !command.is_empty() {
                // Skip leading KEY=value shell assignments so a
                // `TOKEN=secret cargo test` prefix cannot leak.
                command
                    .split_whitespace()
                    .find(|word| {
                        let Some((key, _)) = word.split_once('=') else {
                            return true;
                        };
                        let mut chars = key.chars();
                        !(chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')))
                    })
                    .unwrap_or("")
                    .to_owned()
            } else {
                "tool".to_owned()
            };
            let suffix = if failed { " · failed" } else { "" };
            sink.push(draft(
                "recordedAction",
                format!("tool {display}{suffix}"),
                format!("{display} · status {status}{suffix}"),
                None,
            ));
        }
        "file_edit" | "file_write" | "edit" | "write" | "patch" => {
            let path = first_text(event, &["path", "file_path", "filePath", "file"]);
            if failed {
                // A failed write proves nothing about the file.
                sink.push(draft(
                    "recordedAction",
                    format!("edit {path} · failed"),
                    format!("edit {path} · failed"),
                    None,
                ));
            } else {
                sink.push(draft(
                    "observedArtifactChange",
                    format!("changed {path}"),
                    format!("changed {path}"),
                    Some(ArtifactRef {
                        path: redact(&path),
                        revision: ["commit", "sha", "revision"]
                            .iter()
                            .find_map(|k| str_field(event, k))
                            .map(str::to_owned),
                    }),
                ));
            }
        }
        "error" | "failure" => {
            sink.partial = true;
            sink.push(draft(
                "recordedAction",
                "error".into(),
                first_text(event, &["message", "error", "reason"]),
                None,
            ));
        }
        // Session lifecycle noise we recognize but do not record.
        "status" | "lifecycle" | "todo" | "knowledge" | "secret" | "shell_output" => {}
        _ => sink.unknown_events += 1,
    }
}

fn parse_devin(input: &str, sink: &mut Sink) {
    // A Devin export may be a single JSON document with an events /
    // messages array, or JSONL where each line is one event.
    if let Ok(doc) = serde_json::from_str::<Value>(input) {
        let events = doc
            .get("events")
            .or_else(|| doc.get("messages"))
            .and_then(Value::as_array);
        if let Some(events) = events {
            sink.lines = 1;
            sink.run_id = ["id", "session_id", "sessionId", "devin_id"]
                .iter()
                .find_map(|k| str_field(&doc, k))
                .map(str::to_owned);
            // Events appear in array order, so a cursor keeps the source
            // line monotonic; a bare `"<id>"` search could land on a
            // mention inside another event instead of the event itself.
            let mut search_from = 0usize;
            for (index, event) in events.iter().enumerate() {
                let event_line = ["event_id", "id", "message_id"]
                    .iter()
                    .find_map(|k| {
                        str_field(event, k).and_then(|id| {
                            input
                                .lines()
                                .skip(search_from)
                                .position(|l| {
                                    l.contains(&format!("\"{k}\": \"{id}\""))
                                        || l.contains(&format!("\"{k}\":\"{id}\""))
                                })
                                .map(|p| p + search_from)
                        })
                    })
                    .map(|p| {
                        search_from = p;
                        p as u64 + 1
                    })
                    .unwrap_or(search_from as u64 + 1);
                let raw = event.to_string();
                let salt = format!("e{index}");
                devin_event_record(event, event_line, &raw, &salt, sink);
            }
            return;
        }
    }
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
        devin_event_record(&event, line, raw, "", sink);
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

/// A sidecar key resolves by specificity: the current record id,
/// per-record native ids, the original full-raw alias (still
/// identifies the record), a `line:N` position override, the run-wide
/// session id, and finally the original salted alias — it only
/// encodes line+item+path, so a shared sidecar's coincidental match
/// must not outrank keys that name the run or its records.
fn push_match<'a>(
    matches: &mut Vec<(&'a str, &'static str, &'a str)>,
    map: &'a HashMap<String, String>,
    key: &str,
    kind: &'static str,
) {
    if matches.iter().any(|(existing, _, _)| *existing == key) {
        return;
    }
    if let Some((key, object_id)) = map.get_key_value(key) {
        matches.push((key.as_str(), kind, object_id.as_str()));
    }
}

fn matched_keys<'a>(
    map: &'a HashMap<String, String>,
    record_id: &str,
    native: &NativeIds,
    unsalted_legacy: Option<&str>,
    salted_legacy: Option<&str>,
    line: u64,
) -> Vec<(&'a str, &'static str, &'a str)> {
    let mut matches = Vec::new();
    push_match(&mut matches, map, record_id, "record");
    for id in native.values() {
        push_match(&mut matches, map, id, "native");
    }
    if let Some(id) = unsalted_legacy {
        push_match(&mut matches, map, id, "legacy");
    }
    push_match(&mut matches, map, &format!("line:{line}"), "line");
    if let Some(id) = native.session_id.as_deref() {
        push_match(&mut matches, map, id, "session");
    }
    if let Some(id) = salted_legacy {
        push_match(&mut matches, map, id, "legacy-salted");
    }
    matches
}

#[cfg(test)]
fn mapped_object<'a>(
    map: &'a HashMap<String, String>,
    record_id: &str,
    native: &NativeIds,
    unsalted_legacy: Option<&str>,
    salted_legacy: Option<&str>,
    line: u64,
) -> Option<&'a str> {
    matched_keys(map, record_id, native, unsalted_legacy, salted_legacy, line)
        .first()
        .map(|(_, _, object_id)| *object_id)
}

/// The raw text retained for hashing is capped so records carved from
/// one huge event (a patch touching thousands of files) stay bounded in
/// memory. A truncated raw keeps its remaining length in the hash input,
/// so two different events cannot share a prefix-truncated identity.
const MAX_RAW_CHARS: usize = 4 * 1024;
fn compact_raw(raw: &str) -> String {
    let total = raw.chars().count();
    if total <= MAX_RAW_CHARS {
        return raw.to_owned();
    }
    let prefix: String = raw.chars().take(MAX_RAW_CHARS).collect();
    let tail = &raw[prefix.len()..];
    let tail_hex: String = Sha256::digest(tail.as_bytes())
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{prefix}\u{2026}+{}:{tail_hex}", total - MAX_RAW_CHARS)
}

/// The rec-id scheme changed once: salted records first hashed the salt
/// in place of the raw text, and raw text is now capped. Compute the id
/// the original release would have minted so old sidecars still resolve.
fn legacy_id(format: &str, line: u64, raw: &str, salt: &str) -> Option<String> {
    if !salt.is_empty() {
        Some(record_id(format, line, salt, salt))
    } else if raw.chars().count() > MAX_RAW_CHARS {
        Some(record_id(format, line, raw, ""))
    } else {
        None
    }
}

fn record_id(format: &str, line: u64, raw: &str, salt: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format.as_bytes());
    hasher.update(b":");
    hasher.update(line.to_string().as_bytes());
    hasher.update(b":");
    hasher.update(raw.as_bytes());
    hasher.update(b":");
    hasher.update(salt.as_bytes());
    let hex: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("rec:{}", &hex[..16])
}

pub(super) struct TargetSnapshot {
    snapshot: String,
    bundle_sha256: String,
    object_ids: BTreeSet<String>,
}

fn load_target_snapshot(path: &Path, snapshot: &str) -> Result<TargetSnapshot, ImportError> {
    let bytes = crate::read_bundle(path).map_err(|error| fail(error.to_string()))?;
    crate::validate(&bytes).map_err(|error| fail(format!("invalid target bundle {}: {error}", path.display())))?;
    let bundle: Value = serde_json::from_slice(&bytes)
        .map_err(|e| fail(format!("invalid target bundle {}: {e}", path.display())))?;
    let version = bundle
        .get("versions")
        .and_then(Value::as_array)
        .and_then(|versions| versions.iter().find(|version| version.get("id").and_then(Value::as_str) == Some(snapshot)))
        .ok_or_else(|| fail(format!("target snapshot {snapshot:?} not found in {}", path.display())))?;
    let object_ids = version
        .get("nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|node| node.get("id").and_then(Value::as_str).map(str::to_owned))
        .collect();
    let bundle_sha256: String = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(TargetSnapshot {
        snapshot: snapshot.to_owned(),
        bundle_sha256,
        object_ids,
    })
}

/// Import one user-selected file into an evidence record report.
/// `map_path` is an optional sidecar of record/native/line keys to object ids.
fn import_with_target(
    format_name: &str,
    file: &Path,
    map_path: Option<&Path>,
    target: Option<&TargetSnapshot>,
) -> Result<ImportReport, ImportError> {
    let format = match format_name {
        "codex" => InputFormat::CodexExec,
        "opencode-export" => InputFormat::OpenCodeExport,
        "opencode-run" => InputFormat::OpenCodeRun,
        "claudecode" => InputFormat::ClaudeCode,
        "devin" => InputFormat::Devin,
        _ => {
            return Err(fail(format!(
                "unknown import format {format_name:?}; expected codex, opencode-export, opencode-run, claudecode, or devin"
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
        InputFormat::ClaudeCode => parse_claudecode(&input, &mut sink),
        InputFormat::Devin => parse_devin(&input, &mut sink),
    }

    let mut unmapped = Vec::new();
    let records = sink
        .drafts
        .into_iter()
        .map(|draft| {
            let id = record_id(format.name(), draft.line, &draft.raw, &draft.salt);
            // The legacy alias splits by kind: the full-raw one still
            // identifies the record; the salted one only encodes
            // line+item+path and ranks below run-scoped keys.
            let (unsalted, salted) = if draft.salt.is_empty() {
                (draft.legacy_id.as_deref(), None)
            } else {
                (None, draft.legacy_id.as_deref())
            };
            let matches = matched_keys(&map, &id, &draft.native, unsalted, salted, draft.line);
            let object_id = matches.first().map(|(_, _, object_id)| (*object_id).to_owned());
            if object_id.is_none() {
                unmapped.push(id.clone());
            }
            let candidates = matches
                .iter()
                .map(|(key, kind, object)| MappingMatch {
                    key: (*key).to_owned(),
                    kind,
                    object_id: (*object).to_owned(),
                })
                .collect::<Vec<_>>();
            let mapping = if let Some(winner) = candidates.first().cloned() {
                let winner_object = winner.object_id.clone();
                let conflicts = candidates
                    .iter()
                    .skip(1)
                    .filter(|candidate| candidate.object_id != winner.object_id)
                    .cloned()
                    .collect();
                Some(ImportMapping {
                    object_id: winner_object.clone(),
                    basis: winner,
                    conflicts,
                    candidates,
                    target: target.map_or(
                        MappingTarget {
                            status: "unverified",
                            snapshot: None,
                            bundle_sha256: None,
                        },
                        |target| MappingTarget {
                            status: if target.object_ids.contains(&winner_object) {
                                "present"
                            } else {
                                "missing"
                            },
                            snapshot: Some(target.snapshot.clone()),
                            bundle_sha256: Some(target.bundle_sha256.clone()),
                        },
                    ),
                    confirmation: "unconfirmed",
                })
            } else {
                None
            };
            ImportRecord {
                id,
                kind: draft.kind,
                label: draft.label,
                excerpt: draft.excerpt,
                native: draft.native,
                source: RecordSource {
                    file: redact(&file.display().to_string()),
                    line: draft.line,
                },
                artifact: draft.artifact,
                object_id,
                mapping,
            }
        })
        .collect::<Vec<_>>();

    Ok(ImportReport {
        schema_version: 1,
        provider: format.provider(),
        input: ImportInput {
            file: redact(&file.display().to_string()),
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

#[cfg(test)]
pub(super) fn import(
    format_name: &str,
    file: &Path,
    map_path: Option<&Path>,
) -> Result<ImportReport, ImportError> {
    import_with_target(format_name, file, map_path, None)
}

// --- CLI ------------------------------------------------------------------

/// `preview-provenance import <provider> [format] <file> [--map sidecar.json] [--bundle bundle.json --snapshot id]`
pub(super) fn run(args: &[std::ffi::OsString]) -> Result<ImportReport, ImportError> {
    let mut positional: Vec<String> = Vec::new();
    let mut map_path: Option<PathBuf> = None;
    let mut bundle_path: Option<PathBuf> = None;
    let mut snapshot: Option<String> = None;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        let arg = arg.to_str().ok_or_else(|| fail("import arguments must be UTF-8"))?;
        let mut value = |flag: &str| {
            iter.next()
                .and_then(|v| v.to_str())
                .map(str::to_owned)
                .ok_or_else(|| fail(format!("{flag} expects a value")))
        };
        match arg {
            "--map" => map_path = Some(PathBuf::from(value("--map")?)),
            "--bundle" => bundle_path = Some(PathBuf::from(value("--bundle")?)),
            "--snapshot" => snapshot = Some(value("--snapshot")?),
            _ => positional.push(arg.to_owned()),
        }
    }
    if bundle_path.is_some() != snapshot.is_some() {
        return Err(fail("--bundle and --snapshot must be supplied together"));
    }
    let usage = "usage: import codex <run.jsonl> | import opencode export <session.json> | import opencode run <run.jsonl> | import claudecode <transcript.jsonl> | import devin <session.json|session.jsonl> [--map sidecar.json] [--bundle bundle.json --snapshot id]";
    let (format, file) = match positional.as_slice() {
        [provider, file] if provider == "codex" => ("codex", file.as_str()),
        [provider, file] if provider == "claudecode" => ("claudecode", file.as_str()),
        [provider, file] if provider == "devin" => ("devin", file.as_str()),
        [provider, format, file] if provider == "opencode" && (format == "export" || format == "run") => {
            (if format == "export" { "opencode-export" } else { "opencode-run" }, file.as_str())
        }
        _ => return Err(fail(usage)),
    };
    let target = match (bundle_path, snapshot) {
        (Some(path), Some(snapshot)) => Some(load_target_snapshot(&path, &snapshot)?),
        _ => None,
    };
    import_with_target(format, Path::new(file), map_path.as_deref(), target.as_ref())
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
        assert_eq!(report.stats.malformed[0].line, 10);
        assert_eq!(report.records.len(), report.stats.records);

        let kinds: Vec<_> = report.records.iter().map(|r| r.kind).collect();
        assert!(kinds.iter().filter(|k| **k == "proposal").count() == 4);
        assert!(kinds.iter().filter(|k| **k == "recordedAction").count() == 2);
        assert!(kinds.iter().filter(|k| **k == "observedArtifactChange").count() == 2);
        assert_eq!(report.records.len(), 8);

        // todo_list proposals read the plan items, not a missing `text`.
        let todo = report
            .records
            .iter()
            .find(|r| r.label.starts_with("todo_list:"))
            .unwrap();
        assert!(todo.excerpt.contains("Inspect the label component"));
        // Command arguments stay in the transcript — only the program.
        let cmd = report
            .records
            .iter()
            .find(|r| r.label.starts_with("command_execution:"))
            .unwrap();
        assert_eq!(cmd.label, "command_execution: rg");
        assert!(!cmd.excerpt.contains("'Submit'"));
        // Multi-file changes get distinct deterministic ids.
        let artifacts: Vec<_> = report
            .records
            .iter()
            .filter(|r| r.kind == "observedArtifactChange")
            .map(|r| r.id.as_str())
            .collect();
        assert_ne!(artifacts[0], artifacts[1]);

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
    fn mapping_basis_reports_precise_winner_and_conflicting_fallback() {
        let initial = report("codex", "codex-exec.jsonl", None);
        let original = initial.records.first().unwrap();
        let sidecar = std::env::temp_dir().join(format!(
            "preview-traceability-map-{}-{}.json",
            std::process::id(),
            original.id.strip_prefix("rec:").unwrap()
        ));
        fs::write(
            &sidecar,
            format!(
                r#"{{"schemaVersion":1,"map":{{"{}":"target:review-draft","line:{}":"service:review-draft"}}}}"#,
                original.id, original.source.line
            ),
        )
        .unwrap();
        let mapped = import("codex", &fixture("codex-exec.jsonl"), Some(&sidecar)).unwrap();
        let record = mapped.records.iter().find(|r| r.id == original.id).unwrap();
        assert_eq!(record.object_id.as_deref(), Some("target:review-draft"));
        let mapping = record.mapping.as_ref().expect("matched record exposes mapping metadata");
        assert_eq!(mapping.object_id, "target:review-draft");
        assert_eq!(mapping.basis.key, original.id);
        assert_eq!(mapping.basis.kind, "record");
        assert_eq!(mapping.candidates.len(), 2);
        assert_eq!(mapping.candidates[1].kind, "line");
        assert_eq!(mapping.candidates[1].object_id, "service:review-draft");
        assert_eq!(mapping.conflicts.len(), 1);
        assert_eq!(mapping.conflicts[0].object_id, "service:review-draft");
        assert_eq!(mapping.confirmation, "unconfirmed");
        assert_eq!(mapping.target.status, "unverified");
        assert!(mapping.target.snapshot.is_none());
        let _ = fs::remove_file(&sidecar);

        let json = serde_json::to_string(&record).unwrap();
        assert!(json.contains("\"objectId\":\"target:review-draft\""));
        let unmapped = initial.records.iter().find(|r| r.id != original.id).unwrap();
        assert!(!serde_json::to_string(unmapped).unwrap().contains("\"mapping\""));
    }

    #[test]
    fn target_snapshot_reports_present_missing_and_unconfirmed() {
        let initial = report("codex", "codex-exec.jsonl", None);
        let original = initial.records.first().unwrap();
        let write_sidecar = |object: &str| {
            let sidecar = std::env::temp_dir().join(format!(
                "preview-traceability-target-{}-{}.json",
                std::process::id(),
                object.replace(':', "-")
            ));
            fs::write(
                &sidecar,
                format!(
                    r#"{{"schemaVersion":1,"map":{{"{}":"{object}"}}}}"#,
                    original.id
                ),
            )
            .unwrap();
            sidecar
        };
        let bundle = Path::new(env!("CARGO_MANIFEST_DIR")).join("examples/captured-orders.bundle.json");
        let target = load_target_snapshot(&bundle, "captured-orders-v1").unwrap();

        let present_sidecar = write_sidecar("target:review-draft");
        let present = import_with_target(
            "codex",
            &fixture("codex-exec.jsonl"),
            Some(&present_sidecar),
            Some(&target),
        )
        .unwrap();
        let mapping = present.records[0].mapping.as_ref().unwrap();
        assert_eq!(mapping.target.status, "present");
        assert_eq!(mapping.target.snapshot.as_deref(), Some("captured-orders-v1"));
        assert_eq!(mapping.target.bundle_sha256.as_deref().map(str::len), Some(64));
        assert_eq!(mapping.confirmation, "unconfirmed");

        let missing_sidecar = write_sidecar("target:missing");
        let missing = import_with_target(
            "codex",
            &fixture("codex-exec.jsonl"),
            Some(&missing_sidecar),
            Some(&target),
        )
        .unwrap();
        let mapping = missing.records[0].mapping.as_ref().unwrap();
        assert_eq!(mapping.object_id, "target:missing");
        assert_eq!(mapping.target.status, "missing");
        assert_eq!(mapping.confirmation, "unconfirmed");
        assert!(load_target_snapshot(&bundle, "missing-snapshot").is_err());
        let _ = fs::remove_file(present_sidecar);
        let _ = fs::remove_file(missing_sidecar);
    }

    #[test]
    fn target_snapshot_cli_flags_are_required_as_a_pair() {
        let file = fixture("codex-exec.jsonl");
        let args = |tail: &[&str]| {
            let mut out = vec![
                std::ffi::OsString::from("codex"),
                std::ffi::OsString::from(&file),
            ];
            out.extend(tail.iter().map(std::ffi::OsString::from));
            out
        };
        let error = match run(&args(&["--bundle", "examples/captured-orders.bundle.json"])) {
            Ok(_) => panic!("bundle without snapshot must fail"),
            Err(error) => error.to_string(),
        };
        assert!(error.contains("--bundle and --snapshot must be supplied together"));
        let error = match run(&args(&["--snapshot", "captured-orders-v1"])) {
            Ok(_) => panic!("snapshot without bundle must fail"),
            Err(error) => error.to_string(),
        };
        assert!(error.contains("--bundle and --snapshot must be supplied together"));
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
        assert_eq!(report.stats.records, 6);
        assert!(report.records.iter().any(|r| r.kind == "proposal" && r.label.contains("human instruction")));
        // A patch's `files` array becomes one artifact record per path.
        let paths: Vec<_> = report
            .records
            .iter()
            .filter_map(|r| r.artifact.as_ref().map(|a| a.path.as_str()))
            .collect();
        assert_eq!(paths, ["src/Submit.tsx", "src/Submit.test.tsx"]);
        // Private reasoning and user file attachments never leave the file.
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("hidden chain of thought"));
        assert!(!json.contains("docs/spec.md"));
        assert!(report.records.iter().all(|r| r.native.message_id.is_some()));
        // Real source lines back `line:N` sidecar keys.
        assert!(report.records.iter().all(|r| r.source.line > 0));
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

    #[test]
    fn redaction_edge_cases() {
        // Spaced, quoted, and empty credential assignments.
        assert_eq!(redact("token = abc123 x"), "token = [redacted] x");
        assert_eq!(redact("\"token\": \"abc123\""), "\"token\": \"[redacted]\"");
        assert_eq!(redact("ends with token:"), "ends with token:[redacted]");
        assert_eq!(redact("tokens=notakey"), "tokens=notakey");
        // Private key header without a footer still hides the material.
        assert_eq!(redact("pre -----BEGIN PRIVATE KEY-----\nMIIabc"), "pre [redacted-key]");
        // Windows home path keeps the rest of the line.
        assert_eq!(redact("open C:\\Users\\alice\\f.txt now"), "open C:\\Users\\…\\f.txt now");
        // Unicode around a credential never shifts or panics the cursor.
        assert_eq!(redact("password=à"), "password=[redacted]");
        assert_eq!(redact("İ token=abc"), "İ token=[redacted]");
        // Every path is redacted even when an earlier one ends in prose.
        assert_eq!(
            redact("/Users/alice wrote /Users/bob/f.txt"),
            "/Users/… wrote /Users/…/f.txt"
        );
        // Whitespace inside a quoted value is part of the secret.
        assert_eq!(redact("token=\"ab\u{a0}cd\""), "token=\"[redacted]\"");
        // An unterminated quote cannot swallow the next credential's key.
        assert_eq!(
            redact("token=\"open password=\"leak\""),
            "token=\"[redacted]\""
        );
        // Assignment-like text inside a quoted value stays hidden too.
        assert_eq!(
            redact("token=\"abc password=xyz def\""),
            "token=\"[redacted]\""
        );
        // A value ending in '=' closes at its own quote, not at end of
        // text — the rest of the excerpt survives.
        assert_eq!(
            redact("token=\"abc=\" tail"),
            "token=\"[redacted]\" tail"
        );
        // A token's closing quote followed by a `key=` pair is prose,
        // not an inner secret: `msg="ok"` survives.
        assert_eq!(
            redact("token=\"abc=\"msg=\"ok\""),
            "token=\"[redacted]\"msg=\"ok\""
        );
        // A nested same-quoted credential cut off by end of text is
        // still hidden — `leak` cannot slip out after the quote.
        assert_eq!(redact("token=\"x password=\"leak"), "token=\"[redacted]");
        // A nested secret whose value begins with an assignment stays
        // hidden too.
        assert_eq!(
            redact("token=\"x password=\"key=leak\""),
            "token=\"[redacted]\""
        );
        // … and one beginning with punctuation.
        assert_eq!(
            redact("token=\"x password=\",leak\""),
            "token=\"[redacted]\""
        );
        // A credential pair after the closer is consumed whole — the
        // password pass never sees a bare value.
        assert_eq!(
            redact("token=\"abc=\" password=\"leak\""),
            "token=\"[redacted]\""
        );
        // Punctuation after the closing quote is prose, not a secret.
        assert_eq!(
            redact("token=\"abc=\", tail"),
            "token=\"[redacted]\", tail"
        );
        // A nested credential whose value opens with a spaced
        // assignment still hides through to the outer closer.
        assert_eq!(
            redact("token=\"x password= y= \"leak\"\""),
            "token=\"[redacted]\""
        );
        // A closer followed by sentence-final punctuation or a spaced
        // prose quote does not swallow what comes after it.
        assert_eq!(
            redact("token=\"scope=read\". Next sentence."),
            "token=\"[redacted]\". Next sentence."
        );
        assert_eq!(
            redact("token=\"scope=read\" and \"later\""),
            "token=\"[redacted]\" and \"later\""
        );
        assert_eq!(
            redact("token=\"scope=read\". Server says \"retry\" now"),
            "token=\"[redacted]\". Server says \"retry\" now"
        );
        // A quote right after '=' opens a value, so a spaced word
        // plus quote after it is still secret, not prose quoting.
        assert_eq!(
            redact("token=\"x password=\"leak \" tail\""),
            "token=\"[redacted]\""
        );
        // A lone apostrophe inside a double-quoted assignment value is
        // prose; the closer and everything after it survive. The
        // `x=` makes the scanner reach the apostrophe at all.
        assert_eq!(
            redact("token=\"x=it's fine\" more"),
            "token=\"[redacted]\" more"
        );
        // … an accented contraction is prose too.
        assert_eq!(
            redact("token=\"x=l'été\" more"),
            "token=\"[redacted]\" more"
        );
        // … and a numeric one (90's).
        assert_eq!(
            redact("token=\"x=90's\" more"),
            "token=\"[redacted]\" more"
        );
        // … but an unmatched single quote opening an inner credential
        // is no contraction — the whole rest stays hidden.
        assert_eq!(
            redact("token=\"x password='it\" more"),
            "token=\"[redacted]"
        );
        // A credential opener at the last quote keeps the rest hidden
        // even after whitespace — ` s3cret` was the password.
        assert_eq!(redact("token=\"x password=\" s3cret"), "token=\"[redacted]");
        // A credential opener followed by punctuated prose still
        // hides — `, x "leak"` is secret, not clause prose.
        assert_eq!(
            redact("token=\"x password=\", x \"leak\""),
            "token=\"[redacted]\""
        );
        // A non-credential's `= "` can be the closer — prose quoting
        // after it survives.
        assert_eq!(
            redact("token=\"v = \" and \"retry\""),
            "token=\"[redacted]\" and \"retry\""
        );
        // … but sentence-final punctuation stuck to content may be a
        // secret, so it still pairs and hides.
        assert_eq!(redact("token=\"x password=\".env"), "token=\"[redacted]");
        // An unterminated inner quote of the OTHER type hides to the
        // end instead of letting a later quote end redaction early.
        assert_eq!(
            redact("token='x password=\"it' s more'"),
            "token='[redacted]"
        );
        // Deeply chained nested credentials are iterated, not
        // recursed — no stack growth.
        let deep = format!("token=\"x {}\"", "password=\"v\" ".repeat(2000));
        assert_eq!(redact(&deep), "token=\"[redacted]\"");
        // A long unbroken run inside quotes is still redacted whole,
        // and in linear time: the byte-wise key-boundary gate keeps
        // assignment probing off the quadratic path.
        let big = format!("token=\"{}\" tail", "a".repeat(256 * 1024));
        let start = std::time::Instant::now();
        assert_eq!(redact(&big), "token=\"[redacted]\" tail");
        assert!(
            start.elapsed() < std::time::Duration::from_secs(5),
            "redact() took {:?} — assignment_at is rescanning the run",
            start.elapsed()
        );
    }

    #[test]
    fn claudecode_import() {
        let report = report("claudecode", "claudecode-transcript.jsonl", None);
        assert_eq!(report.provider, "claudecode");
        assert_eq!(report.run.id.as_deref(), Some("cc_1"));
        assert!(report.run.partial, "the failed tool call marks the run partial");
        assert_eq!(report.stats.records, 6);
        assert_eq!(report.stats.malformed.len(), 1);
        // Edit becomes an artifact link; Bash stays an action; tool args are gone.
        assert!(report.records.iter().any(|r| r.kind == "observedArtifactChange" && r.artifact.as_ref().is_some_and(|a| a.path == "src/Submit.tsx")));
        assert!(report.records.iter().any(|r| r.kind == "recordedAction" && r.label == "tool Bash"));
        // A failed Edit (tool_result is_error) is an action, not a change.
        assert!(report.records.iter().any(|r| r.label == "tool Edit · failed"));
        assert!(!report.records.iter().any(|r| r.artifact.as_ref().is_some_and(|a| a.path == "src/Other.tsx")));
        // Multi-block entries mint distinct ids per block.
        let ids: Vec<_> = report.records.iter().map(|r| r.id.clone()).collect();
        let unique: std::collections::HashSet<_> = ids.iter().collect();
        assert_eq!(ids.len(), unique.len());
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("old_string"));
        assert!(!json.contains("npm test"));
        assert!(!json.contains("sk-live9999abcdef"));
        assert!(report.records.iter().all(|r| r.native.session_id.is_some()));
    }

    #[test]
    fn devin_import_document() {
        let report = report("devin", "devin-session.json", None);
        assert_eq!(report.provider, "devin");
        assert_eq!(report.run.id.as_deref(), Some("devin-abc123"));
        assert!(report.run.partial, "error event marks the run partial");
        assert_eq!(report.stats.records, 6);
        assert_eq!(report.stats.unknown_events, 1); // mystery
        assert!(report.records.iter().any(|r| r.kind == "observedArtifactChange" && r.artifact.as_ref().is_some_and(|a| a.path == "src/path_query.rs")));
        // Authorship comes from the event type — no role field needed.
        assert!(report.records.iter().any(|r| r.label.contains("human instruction")));
        // A failed write is an action, not a file change.
        assert!(report.records.iter().any(|r| r.label == "edit src/Bad.tsx · failed"));
        assert!(!report.records.iter().any(|r| r.artifact.as_ref().is_some_and(|a| a.path == "src/Bad.tsx")));
        // Leading KEY=value assignments are skipped for the program name.
        assert!(report.records.iter().any(|r| r.label == "tool cargo"));
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("hunter"), "env assignments must not leak");
        assert!(report.records.iter().all(|r| r.source.line > 0));
        // Same-line events still get distinct ids.
        let ids: Vec<_> = report.records.iter().map(|r| r.id.clone()).collect();
        let unique: std::collections::HashSet<_> = ids.iter().collect();
        assert_eq!(ids.len(), unique.len());
    }

    #[test]
    fn devin_import_jsonl() {
        let report = report("devin", "devin-events.jsonl", None);
        assert_eq!(report.run.id.as_deref(), Some("devin-x1"));
        // The failed write is the only partial source in this fixture.
        assert!(report.run.partial);
        assert_eq!(report.stats.records, 4);
        assert_eq!(report.stats.malformed.len(), 1);
        // Only the program name survives — arguments are dropped.
        let exec = report.records.iter().find(|r| r.label == "tool cargo").unwrap();
        assert_eq!(exec.kind, "recordedAction");
        assert!(report.records.iter().any(|r| r.label == "edit src/Bad.rs · failed"));
    }

    #[test]
    fn salted_legacy_alias_still_links_through_import() {
        // The original release hashed the salt in place of the raw for
        // salted (document-form) records. A sidecar holding only that
        // alias must still link the record — through the last-resort
        // fallback, past the session key.
        // The alias is a literal hash in the fixture sidecar — pinned so
        // a hash-format change in record_id can never pass silently
        // while shipped sidecars stop linking.
        let report = report("devin", "devin-legacy-session.json", Some("devin-legacy-map.json"));
        assert_eq!(report.records.len(), 1);
        assert_eq!(report.records[0].object_id.as_deref(), Some("obj-legacy"));
        assert!(report.unmapped.is_empty());
    }

    #[test]
    fn claudecode_api_error_marks_partial() {
        let mut sink = Sink::new();
        parse_claudecode(
            "{\"type\":\"assistant\",\"isApiErrorMessage\":true,\"message\":{\"role\":\"assistant\",\"content\":\"x\"}}",
            &mut sink,
        );
        assert!(sink.partial);
    }

    #[test]
    fn identical_devin_events_get_distinct_ids() {
        // Same raw text, same document line — only the index salt
        // separates the two records.
        let mut sink = Sink::new();
        parse_devin(
            "{\"events\":[{\"type\":\"user_message\",\"text\":\"hi\"},{\"type\":\"user_message\",\"text\":\"hi\"}]}",
            &mut sink,
        );
        let ids: Vec<_> = sink
            .drafts
            .iter()
            .map(|d| record_id("session-events", d.line, &d.raw, &d.salt))
            .collect();
        assert_eq!(ids.len(), 2);
        assert_ne!(ids[0], ids[1]);
        // The event text itself feeds the id: same position, new text,
        // new id.
        let mut sink = Sink::new();
        parse_devin(
            "{\"events\":[{\"type\":\"user_message\",\"text\":\"bye\"},{\"type\":\"user_message\",\"text\":\"hi\"}]}",
            &mut sink,
        );
        let other: Vec<_> = sink
            .drafts
            .iter()
            .map(|d| record_id("session-events", d.line, &d.raw, &d.salt))
            .collect();
        assert_ne!(ids[0], other[0]);
        assert_eq!(ids[1], other[1]);
    }

    #[test]
    fn identical_claudecode_blocks_get_distinct_ids() {
        let mut sink = Sink::new();
        let entry = serde_json::json!({
            "type": "assistant",
            "sessionId": "s",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "same"}, {"type": "text", "text": "same"}]}
        });
        let raw = entry.to_string();
        claudecode_entry_record(&entry, 1, &raw, &std::collections::HashSet::new(), &mut sink);
        let ids: Vec<_> = sink
            .drafts
            .iter()
            .map(|d| record_id("transcript-jsonl", d.line, &d.raw, &d.salt))
            .collect();
        assert_eq!(ids.len(), 2);
        assert_ne!(ids[0], ids[1]);
        // Different block text at the same position mints a new id.
        let changed = serde_json::json!({
            "type": "assistant",
            "sessionId": "s",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "other"}, {"type": "text", "text": "same"}]}
        });
        let changed_raw = changed.to_string();
        let mut sink = Sink::new();
        claudecode_entry_record(&changed, 1, &changed_raw, &std::collections::HashSet::new(), &mut sink);
        let other: Vec<_> = sink
            .drafts
            .iter()
            .map(|d| record_id("transcript-jsonl", d.line, &d.raw, &d.salt))
            .collect();
        assert_ne!(ids[0], other[0]);
    }

    #[test]
    fn legacy_record_ids_still_resolve_and_outrank_line_keys() {
        // The uncapped-raw alias still identifies the record, so it
        // outranks a line: override — same as the current rec id.
        let legacy = record_id("session-events", 5, &"x".repeat(5000), "");
        let map = HashMap::from([
            (legacy.clone(), "obj-record".to_string()),
            ("line:5".to_string(), "obj-line".to_string()),
        ]);
        assert_eq!(
            mapped_object(&map, "rec:new", &NativeIds::default(), Some(&legacy), None, 5),
            Some("obj-record")
        );
        // A line override still beats the run-wide session default.
        let map = HashMap::from([
            ("line:5".to_string(), "obj-line".to_string()),
            ("devin-x1".to_string(), "obj-session".to_string()),
        ]);
        let native = NativeIds {
            session_id: Some("devin-x1".into()),
            ..NativeIds::default()
        };
        assert_eq!(
            mapped_object(&map, "rec:none", &native, None, None, 5),
            Some("obj-line")
        );
        // A salted alias (line+item+path) loses to both the line
        // override and the run-scoped session key, matching how
        // import() classifies it.
        let salted = record_id("session-events", 5, "e0", "e0");
        let map = HashMap::from([
            (salted.clone(), "obj-alias".to_string()),
            ("line:5".to_string(), "obj-line".to_string()),
            ("devin-x1".to_string(), "obj-session".to_string()),
        ]);
        assert_eq!(
            mapped_object(&map, "rec:none", &native, None, Some(&salted), 5),
            Some("obj-line")
        );
        let map = HashMap::from([
            ("devin-x1".to_string(), "obj-session".to_string()),
            (salted.clone(), "obj-alias".to_string()),
        ]);
        assert_eq!(
            mapped_object(&map, "rec:none", &native, None, Some(&salted), 5),
            Some("obj-session")
        );
    }

    #[test]
    fn truncated_raw_keeps_tail_content_in_the_id() {
        let a = compact_raw(&format!("{}A", "x".repeat(5000)));
        let b = compact_raw(&format!("{}B", "x".repeat(5000)));
        assert_ne!(a, b);
        // Truncated unsalted records still mint their original id.
        let raw = "x".repeat(5000);
        assert_eq!(
            legacy_id("fmt", 1, &raw, ""),
            Some(record_id("fmt", 1, &raw, ""))
        );
        assert_eq!(legacy_id("fmt", 1, "short", ""), None);
    }

    #[test]
    fn same_path_patches_get_distinct_ids() {
        let mut sink = Sink::new();
        for id in ["prt_1", "prt_2"] {
            let part = serde_json::json!({"id": id, "type": "patch", "files": [{"path": "src/a.rs"}]});
            let raw = part.to_string();
            opencode_part_record(&part, None, 0, &raw, "opencode-export", &mut sink);
        }
        let ids: Vec<_> = sink
            .drafts
            .iter()
            .map(|d| record_id("opencode-export", d.line, &d.raw, &d.salt))
            .collect();
        assert_ne!(ids[0], ids[1]);
    }
}
