//! Semi-automatic graph authoring: statically scan a TypeScript/JavaScript
//! source tree into a draft bundle. Every extracted link is marked
//! `inferred` — the scan asserts candidates, and only a reviewer can
//! confirm them, so fabricated structure never enters as confirmed mapping.

use std::collections::BTreeMap;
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
    for relative in relatives.values() {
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
        nodes.push(node);
    }

    let mut edges = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (file, from_relative) in &relatives {
        let text = fs::read_to_string(file)
            .map_err(|e| format!("cannot read {}: {e}", file.display()))?;
        let dir = Path::new(from_relative).parent().unwrap_or(Path::new(""));
        for spec in import_specifiers(&text) {
            let Some(candidate) = normalize(dir, &spec) else {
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
}
