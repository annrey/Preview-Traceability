//! Semi-automatic graph authoring: statically scan a TypeScript/JavaScript
//! source tree into a draft bundle. Every extracted link is marked
//! `inferred` — the scan asserts candidates, and only a reviewer can
//! confirm them, so fabricated structure never enters as confirmed mapping.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

const SOURCE_EXTENSIONS: [&str; 8] = ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"];
const SKIP_DIRS: [&str; 9] = [
    "node_modules",
    ".git",
    "dist",
    "build",
    "coverage",
    "target",
    "out",
    ".next",
    ".cache",
];

/// Extract import specifiers from one source file's text. Only static and
/// dynamic imports plus requires of relative paths produce links — bare
/// package specifiers name external dependencies, not project structure.
pub fn import_specifiers(text: &str) -> Vec<String> {
    let mut specs = Vec::new();
    // One pass up front: first `//` byte offset per line, so the per-specifier
    // comment check is a constant lookup instead of a growing prefix scan
    // (a generated barrel on one line would otherwise scan quadratically).
    let mut line_comment_at: Vec<(usize, usize)> = Vec::new();
    let mut line_start = 0usize;
    let mut first_comment: Option<usize> = None;
    let mut pos = 0usize;
    let raw = text.as_bytes();
    while pos < raw.len() {
        if raw[pos] == b'\n' {
            if let Some(at) = first_comment {
                line_comment_at.push((line_start, at));
            }
            line_start = pos + 1;
            first_comment = None;
        } else if first_comment.is_none() && raw[pos] == b'/' && raw.get(pos + 1) == Some(&b'/') {
            first_comment = Some(pos);
        }
        pos += 1;
    }
    if let Some(at) = first_comment {
        line_comment_at.push((line_start, at));
    }
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    while i < len {
        // Scan for quote characters; look backwards for the keyword shapes
        // that introduce a specifier: `from`, `require(`, `import(`, or a
        // bare `import` statement opener.
        if matches!(bytes[i], b'\'' | b'"' | b'`') {
            let quote = bytes[i];
            if let Some(end) = text[i + 1..].find(quote as char) {
                let spec = &text[i + 1..i + 1 + end];
                if spec.starts_with("./") || spec.starts_with("../") {
                    let before = text[..i].trim_end();
                    // Whitespace-tolerant: `import ('./x')` links exactly like
                    // `import('./x')`. Only the keyword tail matters — bound the
                    // compaction to the last 200 chars (char-boundary safe via
                    // `char_indices`), so generated barrels stay linear work.
                    let start = before
                        .char_indices()
                        .rev()
                        .take(200)
                        .last()
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    let tail = &before[start..];
                    let compact: String = tail.chars().filter(|c| !c.is_whitespace()).collect();
                    let introduces_link = compact.ends_with("from")
                        || compact.ends_with("require(")
                        || compact.ends_with("import(")
                        || compact.ends_with("import");
                    // A `//` earlier on the same line means the import is
                    // commented out and produces no dependency.
                    let line_start = before.rfind('\n').map(|p| p + 1).unwrap_or(0);
                    let commented = line_comment_at
                        .binary_search_by_key(&line_start, |(start, _)| *start)
                        .map(|idx| line_comment_at[idx].1 < i)
                        .unwrap_or(false);
                    if introduces_link && !commented {
                        specs.push(spec.to_string());
                    }
                }
                i += end + 2;
                continue;
            }
        }
        i += 1;
    }
    specs
}

/// Normalize a relative import specifier against the importing file's
/// directory, resolving `.` and `..` without touching the filesystem.
fn normalize(base: &Path, spec: &str) -> Option<PathBuf> {
    let mut out = base.to_path_buf();
    for part in spec.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                // A pop that escapes the scanned tree means the import
                // targets something outside it — no in-tree link exists.
                if !out.pop() {
                    return None;
                }
            }
            segment => out.push(segment),
        }
    }
    // Collapse any residual `.`/`..` components lexically.
    let mut clean = PathBuf::new();
    for component in out.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !clean.pop() {
                    return None;
                }
            }
            other => clean.push(other.as_os_str()),
        }
    }
    Some(clean)
}

/// Resolve a specifier to an actual file: exact path, or with a source
/// extension appended, or as a directory index file.
fn resolve_file(root: &Path, candidate: &Path) -> Option<PathBuf> {
    let direct = root.join(candidate);
    if direct.is_file() {
        return Some(direct);
    }
    // TypeScript ESM sources import the compiled name: `./helper.js` in the
    // source means `helper.ts` on disk (and .mjs/.cjs the .mts/.cts twins).
    if let Some(name) = candidate.file_name().and_then(|n| n.to_str()) {
        // `.js` may compile from either `.ts` or `.tsx` (react-jsx emits
        // components as plain .js), so the twin probe tries both in order.
        let swap: Option<(&str, &[&str])> = if name.ends_with(".jsx") {
            Some((".jsx", &[".tsx"]))
        } else if name.ends_with(".mjs") {
            Some((".mjs", &[".mts"]))
        } else if name.ends_with(".cjs") {
            Some((".cjs", &[".cts"]))
        } else if name.ends_with(".js") {
            Some((".js", &[".ts", ".tsx"]))
        } else {
            None
        };
        if let Some((js, twins)) = swap {
            for ts in twins {
                let twin = candidate
                    .with_file_name(format!("{}{}", &name[..name.len() - js.len()], ts));
                let full = root.join(&twin);
                if full.is_file() {
                    return Some(full);
                }
            }
        }
    }
    for ext in SOURCE_EXTENSIONS {
        // Append textually: `with_extension` would replace a dotted suffix
        // (`./user.service` → `user.ts` instead of `user.service.ts`).
        let with_ext = PathBuf::from(format!("{}.{ext}", candidate.display()));
        let full = root.join(&with_ext);
        if full.is_file() {
            return Some(full);
        }
    }
    for ext in SOURCE_EXTENSIONS {
        let index = candidate.join(format!("index.{ext}"));
        let full = root.join(&index);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

fn collect_sources(dir: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("cannot read {}: {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_str().unwrap_or("");
        // Symlinks are skipped entirely: a link inside the tree can point
        // anywhere, and a draft must never expose files outside the scope
        // the user selected.
        if entry.file_type().map_err(|e| e.to_string())?.is_symlink() {
            continue;
        }
        if path.is_dir() {
            if !SKIP_DIRS.contains(&name) && !name.starts_with('.') {
                collect_sources(&path, out)?;
            }
        } else if path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| SOURCE_EXTENSIONS.contains(&ext))
        {
            out.push(path);
        }
    }
    Ok(())
}

fn module_id(relative: &str) -> String {
    format!("module:{relative}")
}

#[derive(Default, Debug)]
struct StructuralFacts {
    visible_tokens: BTreeSet<String>,
    controls: BTreeSet<String>,
    events: BTreeSet<String>,
    serialization: BTreeSet<String>,
}

fn source_tokens(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for chunk in text.split(|c: char| !c.is_alphanumeric()) {
        let mut start = 0;
        let mut previous_lower = false;
        for (index, c) in chunk.char_indices() {
            if c.is_uppercase() && previous_lower {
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

fn keep_fact_token(token: &str) -> bool {
    token.chars().count() >= 2
        && token.chars().count() <= 24
        && token.chars().any(|c| c.is_alphabetic())
        && !matches!(
            token,
            "the"
                | "and"
                | "for"
                | "with"
                | "that"
                | "this"
                | "from"
                | "are"
                | "you"
                | "not"
                | "const"
                | "return"
                | "function"
                | "export"
                | "import"
                | "value"
                | "as"
                | "if"
                | "in"
                | "of"
                | "or"
                | "to"
                | "be"
                | "an"
                | "is"
                | "id"
                | "key"
                | "map"
                | "new"
                | "true"
                | "false"
                | "null"
                | "undefined"
        )
}

fn secret_shaped_text(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("secret")
        || lower.contains("password")
        || lower.contains("credential")
        || lower.contains("authorization")
        || lower.contains("apikey")
        || lower.contains("api key")
        || lower.contains("token")
        || lower.contains("bearer ")
        || lower.contains("sk-")
        || lower.contains("ghp_")
        || lower.contains("xox")
}

fn redacted_code(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    #[derive(Clone, Copy, PartialEq)]
    enum State { Normal, Single, Double, Template, LineComment, BlockComment }
    let mut state = State::Normal;
    while let Some(c) = chars.next() {
        match state {
            State::Normal => {
                let comment_context = !matches!(out.chars().last(), Some(':') | Some('[') | Some('/'));
                if comment_context && c == '/' && chars.peek() == Some(&'/') {
                    chars.next();
                    out.push(' ');
                    out.push(' ');
                    state = State::LineComment;
                } else if comment_context && c == '/' && chars.peek() == Some(&'*') {
                    chars.next();
                    out.push(' ');
                    out.push(' ');
                    state = State::BlockComment;
                } else if c == '\'' {
                    out.push(' ');
                    state = State::Single;
                } else if c == '"' {
                    out.push(' ');
                    state = State::Double;
                } else if c == '`' {
                    out.push(' ');
                    state = State::Template;
                } else {
                    out.push(c);
                }
            }
            State::Single | State::Double | State::Template => {
                let closing = match state {
                    State::Single => '\'',
                    State::Double => '"',
                    _ => '`',
                };
                if c == '\\' {
                    out.push(' ');
                    if chars.next().is_some() { out.push(' '); }
                } else {
                    if c == closing { state = State::Normal; }
                    out.push(if c == '\n' { '\n' } else { ' ' });
                }
            }
            State::LineComment => {
                if c == '\n' {
                    out.push('\n');
                    state = State::Normal;
                } else {
                    out.push(' ');
                }
            }
            State::BlockComment => {
                if c == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    out.push(' ');
                    out.push(' ');
                    state = State::Normal;
                } else {
                    out.push(if c == '\n' { '\n' } else { ' ' });
                }
            }
        }
    }
    out
}

fn strip_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    #[derive(Clone, Copy, PartialEq)]
    enum State { Normal, Single, Double, Template, LineComment, BlockComment }
    let mut state = State::Normal;
    while let Some(c) = chars.next() {
        match state {
            State::Normal => {
                let comment_context = !matches!(out.chars().last(), Some(':') | Some('[') | Some('/'));
                if comment_context && c == '/' && chars.peek() == Some(&'/') {
                    chars.next();
                    out.push(' ');
                    out.push(' ');
                    state = State::LineComment;
                } else if comment_context && c == '/' && chars.peek() == Some(&'*') {
                    chars.next();
                    out.push(' ');
                    out.push(' ');
                    state = State::BlockComment;
                } else if c == '\'' {
                    out.push(c);
                    state = State::Single;
                } else if c == '"' {
                    out.push(c);
                    state = State::Double;
                } else if c == '`' {
                    out.push(c);
                    state = State::Template;
                } else {
                    out.push(c);
                }
            }
            State::Single | State::Double | State::Template => {
                let closing = match state {
                    State::Single => '\'',
                    State::Double => '"',
                    _ => '`',
                };
                out.push(c);
                if c == '\\' {
                    if let Some(escaped) = chars.next() { out.push(escaped); }
                } else if c == closing {
                    state = State::Normal;
                }
            }
            State::LineComment => {
                if c == '\n' {
                    out.push('\n');
                    state = State::Normal;
                } else {
                    out.push(' ');
                }
            }
            State::BlockComment => {
                if c == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    out.push(' ');
                    out.push(' ');
                    state = State::Normal;
                } else {
                    out.push(if c == '\n' { '\n' } else { ' ' });
                }
            }
        }
    }
    out
}

fn add_visible_fragment(out: &mut BTreeSet<String>, bytes: &[u8]) {
    let Ok(fragment) = std::str::from_utf8(bytes) else { return };
    let fragment = fragment.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, '"' | '\'' | '`' | '(' | ')' | ';')
    });
    if !fragment.is_empty()
        && fragment.chars().count() <= 160
        && fragment.chars().any(|c| c.is_alphabetic())
        && !secret_shaped_text(fragment)
        && !fragment.contains("=>")
        && !fragment.contains('=')
    {
        out.extend(source_tokens(fragment).into_iter().filter(|token| keep_fact_token(token)));
    }
}

fn skip_balanced_expression(bytes: &[u8], start: usize) -> usize {
    let mut depth = 0usize;
    let mut index = start;
    while index < bytes.len() {
        match bytes[index] {
            b'{' => depth += 1,
            b'}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 { return index + 1 }
            }
            _ => {}
        }
        index += 1;
    }
    index
}

fn visible_ui_tokens(text: &str) -> BTreeSet<String> {
    visible_ui_tokens_at_depth(text, 0)
}

fn visible_ui_tokens_at_depth(text: &str, depth: usize) -> BTreeSet<String> {
    let bytes = text.as_bytes();
    let mut out = BTreeSet::new();
    let mut inside_tag = false;
    let mut index = 0usize;
    while index < bytes.len() {
        match bytes[index] {
            b'<' if bytes
                .get(index + 1)
                .is_some_and(|next| next.is_ascii_alphabetic() || *next == b'/') =>
            {
                inside_tag = true;
            }
            b'>' if inside_tag => {
                inside_tag = false;
                let mut segment_start = index + 1;
                let mut cursor = segment_start;
                while cursor < bytes.len() && bytes[cursor] != b'<' {
                    if bytes[cursor] == b'{' {
                        add_visible_fragment(&mut out, &bytes[segment_start..cursor]);
                        let expression_end = skip_balanced_expression(bytes, cursor);
                        if depth < 8 && expression_end <= bytes.len() && expression_end > cursor + 1 && bytes[expression_end - 1] == b'}' {
                            if let Ok(expression) = std::str::from_utf8(&bytes[cursor + 1..expression_end - 1]) {
                                out.extend(visible_ui_tokens_at_depth(expression, depth + 1));
                            }
                        }
                        cursor = expression_end;
                        segment_start = cursor;
                    } else {
                        cursor += 1;
                    }
                }
                add_visible_fragment(&mut out, &bytes[segment_start..cursor]);
                index = cursor;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    out
}

fn attr_value(tag_lower: &str, tag_original: &str, attr: &str) -> Option<String> {
    let mut offset = 0usize;
    while let Some(pos) = tag_lower[offset..].find(attr).map(|pos| pos + offset) {
        let name_start = pos;
        let mut cursor = pos + attr.len();
        offset = cursor;
        let boundary = name_start == 0 || tag_lower[..name_start].chars().last().is_some_and(char::is_whitespace);
        if !boundary { continue }
        while let Some(c) = tag_lower[cursor..].chars().next().filter(|c| c.is_whitespace()) { cursor += c.len_utf8(); }
        if !tag_lower[cursor..].starts_with('=') { continue }
        cursor += 1;
        while let Some(c) = tag_lower[cursor..].chars().next().filter(|c| c.is_whitespace()) { cursor += c.len_utf8(); }
        let Some(quote) = tag_lower[cursor..].chars().next().filter(|c| matches!(c, '"' | '\'')) else { continue };
        cursor += 1;
        let value_start = cursor;
        let rest = &tag_lower[value_start..];
        if let Some(end) = rest.find(quote) {
            let value_end = value_start + end;
            if tag_original.is_char_boundary(value_start) && tag_original.is_char_boundary(value_end) {
                let value = &tag_original[value_start..value_end];
                if !value.is_empty()
                    && value.chars().count() <= 40
                    && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'))
                {
                    return Some(value.to_string());
                }
            }
        }
    }
    None
}

fn byte_window_end(text: &str, start: usize, max_len: usize) -> usize {
    let mut end = (start + max_len).min(text.len());
    while !text.is_char_boundary(end) { end -= 1; }
    end
}

fn extract_controls(lower: &str, original: &str) -> BTreeSet<String> {
    let mut controls = BTreeSet::new();
    for kind in ["select", "input", "button", "textarea"] {
        let open = format!("<{kind}");
        let mut cursor = 0;
        while let Some(pos) = lower[cursor..].find(&open).map(|pos| pos + cursor) {
            let after = pos + open.len();
            if lower[after..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric())
            {
                cursor = after;
                continue;
            }
            let end = lower[pos..]
                .find('>')
                .map(|end| pos + end)
                .unwrap_or_else(|| byte_window_end(lower, pos, 300));
            let end = end.min(lower.len());
            let tag_lower = &lower[pos..end];
            let tag_original = &original[pos..end];
            let control_type = attr_value(tag_lower, tag_original, "type");
            if control_type.as_deref().is_some_and(|value| value.eq_ignore_ascii_case("hidden")) {
                cursor = end.max(after);
                continue;
            }
            let name = attr_value(tag_lower, tag_original, "name")
                .or_else(|| attr_value(tag_lower, tag_original, "id"))
                .filter(|name| !secret_shaped_text(name));
            controls.insert(
                name.map(|name| format!("{kind}:{name}"))
                    .unwrap_or_else(|| kind.to_string()),
            );
            cursor = end.max(after);
        }
        for quote in ['"', '\''] {
            if lower.contains(&format!("createelement({quote}{kind}{quote})")) {
                controls.insert(kind.to_string());
            }
        }
    }
    controls
}

fn extract_events(lower: &str, controls: &BTreeSet<String>) -> BTreeSet<String> {
    let mut events = BTreeSet::new();
    for kind in ["change", "click", "submit", "input"] {
        if lower.contains(&format!(".on{kind}"))
            || lower.contains(&format!("on{kind}"))
            || lower.contains(&format!("addeventlistener('{kind}'"))
            || lower.contains(&format!("addeventlistener(\"{kind}\""))
        {
            events.insert(kind.to_string());
        }
    }
    for control in controls {
        let Some((kind, name)) = control.split_once(':') else {
            continue;
        };
        for quote in ['"', '\''] {
            let needle = format!("nameditem({quote}{}{quote})", name.to_ascii_lowercase());
            let mut cursor = 0;
            while let Some(pos) = lower[cursor..].find(&needle).map(|pos| pos + cursor) {
                let prefix = &lower[..pos];
                for declarer in ["const ", "let ", "var "] {
                    if let Some(declared) = prefix.rfind(declarer) {
                        let variable: String = prefix[declared + declarer.len()..]
                            .chars()
                            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                            .collect();
                        if !variable.is_empty() {
                            for event in ["change", "click", "input"] {
                                if lower.contains(&format!("{variable}.on{event}")) {
                                    events.insert(format!("{event}:{name}"));
                                }
                            }
                        }
                        break;
                    }
                }
                cursor = pos + needle.len();
            }
        }
        let tag_start = format!("<{kind}");
        let mut cursor = 0;
        while let Some(pos) = lower[cursor..].find(&tag_start).map(|pos| pos + cursor) {
            let after = pos + tag_start.len();
            if lower[after..].chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) {
                cursor = after;
                continue;
            }
            let end = lower[pos..]
                .find('>')
                .map(|end| pos + end)
                .unwrap_or_else(|| byte_window_end(lower, pos, 300));
            let tag = &lower[pos..end.min(lower.len())];
            if tag.contains(&format!("name=\"{}\"", name.to_ascii_lowercase())) || tag.contains(&format!("name='{}'", name.to_ascii_lowercase()))
            {
                for event in ["change", "click", "input"] {
                    if tag.contains(&format!("on{event}")) {
                        events.insert(format!("{event}:{name}"));
                    }
                }
            }
            cursor = end.max(after);
        }
    }
    events
}

fn extract_serialization(text: &str) -> BTreeSet<String> {
    let redacted = redacted_code(text);
    let lower = redacted.to_ascii_lowercase();
    let mut out = BTreeSet::new();
    let mut positions = Vec::new();
    for needle in [
        "serialize",
        "deserialize",
        "stringify",
        "json.parse"
    ] {
        let mut cursor = 0;
        while let Some(pos) = lower[cursor..].find(needle).map(|pos| pos + cursor) {
            positions.push(pos);
            cursor = pos + needle.len();
        }
    }
    for pos in positions {
        let start = pos.saturating_sub(80);
        let end = (pos + 120).min(redacted.len());
        if !redacted.is_char_boundary(start) || !redacted.is_char_boundary(end) {
            continue;
        }
        for token in source_tokens(&redacted[start..end]) {
            if keep_fact_token(&token)
                && !matches!(
                    token.as_str(),
                    "serialize"
                        | "deserialize"
                        | "stringify"
                        | "parse"
                        | "const"
                        | "return"
                        | "await"
                        | "async"
                )
            {
                out.insert(token);
            }
        }
    }
    if lower.contains("json.stringify") || lower.contains("json.parse") {
        out.insert("json".into());
    }
    out
}

fn structural_facts(text: &str) -> StructuralFacts {
    let uncommented = strip_comments(text);
    let lower = uncommented.to_ascii_lowercase();
    let controls = extract_controls(&lower, &uncommented);
    StructuralFacts {
        visible_tokens: visible_ui_tokens(&uncommented),
        events: extract_events(&lower, &controls),
        controls,
        serialization: extract_serialization(text),
    }
}

fn bounded_join(values: &BTreeSet<String>, max_chars: usize) -> String {
    let mut out = String::new();
    for value in values {
        let needed = value.chars().count() + usize::from(!out.is_empty());
        if out.chars().count() + needed > max_chars {
            if out.is_empty() {
                return value.chars().take(max_chars).collect();
            }
            break;
        }
        if !out.is_empty() {
            out.push(',');
        }
        out.push_str(value);
    }
    out
}

/// Scan `root` and emit a draft bundle as JSON. The snapshot is a single
/// version whose every edge is `inferred` — nothing here is confirmed
/// mapping until a reviewer says so.
pub fn scan(root: &Path, snapshot_id: &str) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("{} is not a directory", root.display()));
    }
    let mut files = Vec::new();
    collect_sources(root, &mut files)?;
    files.sort();
    if files.is_empty() {
        return Err(format!(
            "no TypeScript/JavaScript sources found under {}",
            root.display()
        ));
    }

    let mut relatives: BTreeMap<PathBuf, String> = BTreeMap::new();
    for file in &files {
        let relative = file
            .strip_prefix(root)
            .map_err(|e| e.to_string())?
            .to_str()
            .ok_or("non-UTF-8 path")?
            .to_string();
        relatives.insert(file.clone(), relative);
    }

    let valid_symbol = |symbol: &str| {
        !symbol.trim().is_empty()
            && symbol.chars().count() <= 100
            && !symbol
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '\''))
    };
    let mut skipped = Vec::new();
    let mut dropped: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut nodes = Vec::new();
    let mut imports_by_file: BTreeMap<PathBuf, Vec<String>> = BTreeMap::new();
    for (file, relative) in &relatives {
        if module_id(relative).chars().count() > 128 {
            skipped.push(format!("{relative}: node id would exceed 128 characters"));
            dropped.insert(relative.clone());
            continue;
        }
        let stem = Path::new(relative)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("module");
        let parent = Path::new(relative)
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .unwrap_or("");
        let language = if relative.ends_with(".ts")
            || relative.ends_with(".tsx")
            || relative.ends_with(".mts")
            || relative.ends_with(".cts")
        {
            "typescript"
        } else {
            "javascript"
        };
        if !valid_symbol(stem) {
            skipped.push(format!("{relative}: file name cannot anchor a code link"));
            dropped.insert(relative.clone());
            continue;
        }
        let kind = if relative.ends_with(".tsx") || relative.ends_with(".jsx") {
            "component"
        } else {
            "service"
        };
        let mut node = json!({
            "id": module_id(relative),
            "label": stem,
            "kind": kind,
            "description": "Scanned module — unconfirmed draft structure.",
            "codeLinks": [{
                "path": relative,
                "symbol": stem,
                "language": language,
                "revision": snapshot_id,
            }],
        });
        if stem == "index" && !parent.is_empty() {
            node["contextLabel"] = json!(parent);
        }
        let text = fs::read_to_string(file)
            .map_err(|e| format!("cannot read {}: {e}", file.display()))?;
        imports_by_file.insert(file.clone(), import_specifiers(&text));
        let facts = structural_facts(&text);
        let mut plugin_data = serde_json::Map::new();
        plugin_data.insert("scan.extractor".into(), json!("typescript-static-v1"));
        for (key, values, max) in [
            ("scan.visibletext", &facts.visible_tokens, 360),
            ("scan.controls", &facts.controls, 240),
            ("scan.events", &facts.events, 240),
            ("scan.serialization", &facts.serialization, 240),
        ] {
            let value = bounded_join(values, max);
            if !value.is_empty() { plugin_data.insert(key.into(), json!(value)); }
        }
        node["pluginData"] = Value::Object(plugin_data);
        nodes.push(node);
    }

    let mut edges = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (file, from_relative) in &relatives {
        if dropped.contains(from_relative) { continue }
        let imports = imports_by_file.get(file).ok_or_else(|| format!("missing scanned imports for {}", file.display()))?;
        let dir = Path::new(from_relative).parent().unwrap_or(Path::new(""));
        for spec in imports {
            let Some(candidate) = normalize(dir, spec) else {
                continue;
            };
            if let Some(resolved) = resolve_file(root, &candidate) {
                if let Some(to_relative) = relatives.get(&resolved) {
                    if to_relative != from_relative
                        && !dropped.contains(from_relative)
                        && !dropped.contains(to_relative)
                    {
                        let key = (from_relative.clone(), to_relative.clone());
                        if seen.insert(key) {
                            edges.push(json!({
                                "from": module_id(from_relative),
                                "to": module_id(to_relative),
                                "type": "dependsOn",
                                "inferred": true,
                            }));
                        }
                    }
                }
            }
        }
    }

    for skip in &skipped {
        eprintln!("scan: skipped {skip}");
    }
    if nodes.is_empty() {
        return Err(format!(
            "every discovered module was skipped ({}); no draft produced: {}",
            skipped.len(),
            skipped.join("; ")
        ));
    }
    Ok(json!({
        "schemaVersion": 1,
        "versions": [{
            "id": snapshot_id,
            "label": format!("Scanned draft — all links unconfirmed ({})", root.display()),
            "nodes": nodes,
            "edges": edges,
        }],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_relative_imports_only() {
        let text = r#"
import alpha from './alpha';
import { beta } from "../beta";
import pkg from 'lodash';
const gamma = require('./gamma');
const delta = import('./delta');
export { omega } from './omega';
import './side-effect';
// import commented from './commented';
import ('./spaced-paren');
"#;
        let specs = import_specifiers(text);
        assert_eq!(
            specs,
            vec![
                "./alpha",
                "../beta",
                "./gamma",
                "./delta",
                "./omega",
                "./side-effect",
                "./spaced-paren"
            ]
        );
    }

    #[test]
    fn resolves_parent_segments_lexically() {
        let base = Path::new("src/feature");
        assert_eq!(normalize(base, "./a.ts"), Some(PathBuf::from("src/feature/a.ts")));
        assert_eq!(normalize(base, "../shared/b.ts"), Some(PathBuf::from("src/shared/b.ts")));
        assert_eq!(normalize(Path::new(""), "../outside.ts"), None, "escaping the tree yields no link");
    }

    #[test]
    fn skipped_long_module_names_do_not_fail_the_remaining_scan() {
        let root = std::env::temp_dir().join(format!("pt-scan-long-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("valid.ts"), "export const valid = true;\n").unwrap();
        std::fs::write(root.join(format!("{}.ts", "very-long-name-".repeat(12))), "export const skipped = true;\n").unwrap();
        let result = scan(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let bundle = result.expect("valid modules still scan when another module is skipped");
        assert!(bundle["versions"][0]["nodes"].as_array().unwrap().iter().any(|node| node["id"] == "module:valid.ts"));
    }

    #[test]
    fn scan_emits_inferred_edges_and_validate_accepts() {
        // Scan this repository's own example scan fixture: two modules, one
        // importing the other.
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("examples/scan-sample");
        let bundle = scan(&root, "scan").expect("scan fixture");
        let nodes = bundle["versions"][0]["nodes"].as_array().unwrap();
        let edges = bundle["versions"][0]["edges"].as_array().unwrap();
        assert!(nodes.len() >= 2, "fixture has at least two modules");
        assert!(!edges.is_empty(), "fixture import produces an edge");
        assert!(edges.iter().all(|edge| edge["inferred"] == json!(true)));
        // The draft must be a valid bundle — scan output is never so broken
        // that validate rejects it.
        crate::validate(serde_json::to_string(&bundle).unwrap().as_bytes())
            .expect("scanned bundle validates");
    }

    #[test]
    fn structural_facts_extract_ui_ownership_without_secret_strings() {
        let text = r#"
const apiToken = 'sk-live-secret-token';
export function renderFinding() {
  return `<label>Original runtime reference <select name="run"><option value="">None</option></select></label><button id="save">Save finding</button>`;
}
const runField = form.elements.namedItem('run') as HTMLSelectElement;
runField.onchange = () => {};
document.querySelector('button')?.addEventListener('click', save);
function serializeFinding(input) { return JSON.stringify(input); }
"#;
        let facts = structural_facts(text);
        assert!(facts.visible_tokens.contains("original"));
        assert!(facts.visible_tokens.contains("runtime"));
        assert!(facts.visible_tokens.contains("reference"));
        assert!(facts.controls.contains("select:run"));
        assert!(facts.events.contains("change:run"));
        assert!(facts.events.contains("click"));
        assert!(facts.serialization.contains("finding"));
        assert!(facts.serialization.contains("json"));
        assert!(!format!("{facts:?}").contains("sk-live-secret-token"));
    }

    #[test]
    fn structural_facts_do_not_copy_secret_shaped_or_string_literal_content() {
        let text = r##"
export function renderFinding() {
  return `<div>token sk-live-secret-token</div>`;
}
const payload = serializeFinding("secretInternalValue");
"##;
        let facts = structural_facts(text);
        let rendered = format!("{facts:?}");
        for forbidden in ["sk-live-secret-token", "secretInternalValue", "secretinternal", "live"] {
            assert!(!rendered.contains(forbidden), "{forbidden} leaked in {rendered}");
        }
    }

    #[test]
    fn unicode_before_serialization_code_does_not_break_fact_extraction() {
        let text = format!("{} function serializeFinding(input) {{ return JSON.stringify(input); }}", "İ".repeat(300));
        let facts = structural_facts(&text);
        assert!(facts.serialization.contains("finding"));
    }

    #[test]
    fn camel_case_named_controls_keep_event_association() {
        let facts = structural_facts(r#"
const markup = `<select name="runId"></select>`;
const runField = form.elements.namedItem('runId') as HTMLSelectElement;
runField.onchange = () => {};
"#);
        assert!(facts.events.contains("change:runId"), "{facts:?}");
    }

    #[test]
    fn unicode_in_unclosed_control_markup_does_not_panic() {
        let text = format!("<select name=\"run\" {}", "İ".repeat(200));
        let facts = structural_facts(&text);
        assert!(facts.controls.contains("select:run"));
    }

    #[test]
    fn control_names_preserve_camel_case_for_token_matching() {
        let facts = structural_facts(r#"<label>Run <select name="runId"></select></label>"#);
        assert!(facts.controls.contains("select:runId"));
    }

    #[test]
    fn comment_stripping_does_not_erase_regexes_or_visible_urls() {
        let facts = structural_facts(r#"
const pattern = /[/*]/;
const markup = `<a>https://example.test</a><select name="run"></select>`;
"#);
        assert!(facts.controls.contains("select:run"), "{facts:?}");
    }

    #[test]
    fn structural_facts_ignore_commented_hidden_and_secret_shaped_controls() {
        let facts = structural_facts(r#"
// <input name="apiToken">
/* <select name="sk-live-secret"></select> */
const hidden = `<input type="hidden" name="apiToken">`;
const visible = `<select name="run"></select>`;
"#);
        assert!(facts.controls.contains("select:run"), "{facts:?}");
        let rendered = format!("{facts:?}");
        for forbidden in ["apiToken", "apitoken", "sk-live-secret"] {
            assert!(!rendered.contains(forbidden), "{forbidden} leaked in {rendered}");
        }
    }

    #[test]
    fn control_type_matching_uses_real_attribute_names_and_spacing() {
        let facts = structural_facts(r#"
const markup = `<input data-type="hidden" name="run"><input type = "hidden" name="hiddenrun">`;
"#);
        assert!(facts.controls.contains("input:run"), "{facts:?}");
        assert!(!facts.controls.contains("input:hiddenrun"), "{facts:?}");
    }

    #[test]
    fn unicode_attribute_spacing_does_not_panic() {
        let facts = structural_facts("<input type\u{00a0}=\u{00a0}\"hidden\" name=\"run\">");
        assert!(!facts.controls.contains("input:run"), "{facts:?}");
    }

    #[test]
    fn inline_handlers_are_extracted_from_later_controls() {
        let facts = structural_facts(r#"
const markup = `<select name="first" onchange="a()"></select><select name="second" onchange="b()"></select>`;
"#);
        assert!(facts.events.contains("change:first"), "{facts:?}");
        assert!(facts.events.contains("change:second"), "{facts:?}");
    }

    #[test]
    fn visible_text_inside_conditional_markup_is_extracted() {
        let facts = structural_facts(r#"const view = <div>{ready && <span>Original runtime reference</span>}</div>;"#);
        assert!(facts.visible_tokens.contains("original"), "{facts:?}");
        assert!(facts.visible_tokens.contains("runtime"), "{facts:?}");
    }

    #[test]
    fn visible_text_after_jsx_expressions_is_extracted() {
        let facts = structural_facts(r#"const button = <button>{icon}Save</button>;"#);
        assert!(facts.visible_tokens.contains("save"), "{facts:?}");
    }

    #[test]
    fn structural_fact_values_remain_bounded_single_lines() {
        let text = format!("<label>{}</label><select name=\"run\"></select>", "visible ".repeat(300));
        let facts = structural_facts(&text);
        for value in [
            bounded_join(&facts.visible_tokens, 360),
            bounded_join(&facts.controls, 240),
            bounded_join(&facts.events, 240),
            bounded_join(&facts.serialization, 240),
        ] {
            assert!(value.chars().count() <= 360);
            assert!(!value.chars().any(|c| c == '\n' || c.is_control()));
        }
    }
}
