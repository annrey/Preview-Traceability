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

struct ParsedSource {
    tree: tree_sitter::Tree,
    /// A real syntax error. JSX-text `&` recovery is not partial: the
    /// recovered tree still addresses the original source bytes.
    partial: bool,
    /// `line:column` of the tree-sitter error, 1-based, with no source text.
    parse_location: Option<String>,
    /// The only errors were unescaped `&` in JSX text. Declarations from
    /// the recovered tree are safe to anchor.
    jsx_text: bool,
}

fn parse_source(text: &str, tsx: bool) -> Result<ParsedSource, String> {
    let mut parser = tree_sitter::Parser::new();
    let language = if tsx {
        tree_sitter_typescript::LANGUAGE_TSX
    } else {
        tree_sitter_typescript::LANGUAGE_TYPESCRIPT
    };
    parser
        .set_language(&language.into())
        .map_err(|error| format!("cannot load tree-sitter TypeScript grammar: {error}"))?;
    let tree = parser
        .parse(text, None)
        .ok_or_else(|| "tree-sitter produced no parse tree".to_string())?;
    if !tree.root_node().has_error() {
        return Ok(ParsedSource {
            tree,
            partial: false,
            parse_location: None,
            jsx_text: false,
        });
    }
    if let Some(recovered) = recover_jsx_text_ampersands(&mut parser, text, &tree) {
        return Ok(recovered);
    }
    let parse_location = first_parse_location(text, tree.root_node());
    Ok(ParsedSource {
        tree,
        partial: true,
        parse_location,
        jsx_text: false,
    })
}

fn walk_all<'tree>(root: tree_sitter::Node<'tree>) -> Vec<tree_sitter::Node<'tree>> {
    let mut nodes = Vec::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        nodes.push(node);
        for index in (0..node.child_count()).rev() {
            if let Some(child) = node.child(index) {
                stack.push(child);
            }
        }
    }
    nodes
}

fn byte_location(text: &str, index: usize) -> String {
    let index = index.min(text.len());
    let prefix = &text[..index];
    let line = prefix.bytes().filter(|byte| *byte == b'\n').count() + 1;
    let column = prefix.chars().rev().take_while(|c| *c != '\n').count() + 1;
    format!("{line}:{column}")
}

fn join_locations(text: &str, positions: &[usize]) -> String {
    let mut out = String::new();
    for index in positions {
        let label = byte_location(text, *index);
        let needed = label.chars().count() + usize::from(!out.is_empty());
        if out.chars().count() + needed > 500 {
            break;
        }
        if !out.is_empty() {
            out.push(',');
        }
        out.push_str(&label);
    }
    out
}

fn first_parse_location(text: &str, root: tree_sitter::Node<'_>) -> Option<String> {
    let mut earliest: Option<tree_sitter::Node<'_>> = None;
    for node in walk_all(root) {
        if !node.is_error() && !node.is_missing() {
            continue;
        }
        let replace = earliest.is_none_or(|current| node.start_byte() < current.start_byte());
        if replace {
            earliest = Some(node);
        }
    }
    earliest.map(|node| byte_location(text, node.start_byte()))
}

fn is_character_reference(text: &str, index: usize) -> bool {
    let Some(rest) = text.get(index + 1..) else {
        return false;
    };
    let Some(end) = rest.find(';') else {
        return false;
    };
    let body = &rest[..end];
    if body.is_empty() || body.chars().count() > 32 {
        return false;
    }
    if let Some(hex) = body.strip_prefix("#x").or_else(|| body.strip_prefix("#X")) {
        return !hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    if let Some(digits) = body.strip_prefix('#') {
        return !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit());
    }
    body.chars().all(|c| c.is_ascii_alphanumeric())
}

fn recoverable_ampersand(text: &str, index: usize, error: tree_sitter::Node<'_>) -> bool {
    let bytes = text.as_bytes();
    if bytes.get(index) != Some(&b'&') {
        return false;
    }
    if matches!(bytes.get(index + 1), Some(b'&' | b'=')) {
        return false;
    }
    if is_character_reference(text, index) {
        return false;
    }
    if index > 0 && bytes[index - 1] == b'>' {
        return true;
    }
    let mut current = Some(error);
    while let Some(node) = current {
        if matches!(node.kind(), "jsx_element" | "jsx_fragment" | "jsx_text") {
            return true;
        }
        current = node.parent();
    }
    false
}

/// Replace JSX-text `&` with a space and reparse. The substitute is one
/// byte, so every other token keeps the original source offset. Recovery
/// is refused when any error is not explained by such an ampersand, which
/// keeps `export function (` unparsed.
fn recover_jsx_text_ampersands(
    parser: &mut tree_sitter::Parser,
    text: &str,
    tree: &tree_sitter::Tree,
) -> Option<ParsedSource> {
    let nodes = walk_all(tree.root_node());
    if nodes.iter().any(|node| node.is_missing()) {
        return None;
    }
    let errors: Vec<_> = nodes.into_iter().filter(|node| node.is_error()).collect();
    if errors.is_empty() {
        return None;
    }
    let bytes = text.as_bytes();
    let mut positions = Vec::new();
    for error in &errors {
        let mut index = error.start_byte();
        while index < error.end_byte() {
            if bytes.get(index) == Some(&b'&') && recoverable_ampersand(text, index, *error) {
                positions.push(index);
            }
            index += 1;
        }
    }
    positions.sort_unstable();
    positions.dedup();
    if positions.is_empty() {
        return None;
    }
    let explained = errors.iter().all(|error| {
        positions
            .iter()
            .any(|index| *index >= error.start_byte() && *index < error.end_byte())
    });
    if !explained {
        return None;
    }
    let mut shadow = text.to_string();
    for index in positions.iter().rev() {
        let index = *index;
        if !shadow.is_char_boundary(index) {
            return None;
        }
        shadow.replace_range(index..index + 1, " ");
    }
    let recovered = parser.parse(&shadow, None)?;
    if recovered.root_node().has_error() {
        return None;
    }
    let location = join_locations(text, &positions);
    if location.is_empty() {
        return None;
    }
    Some(ParsedSource {
        tree: recovered,
        partial: false,
        parse_location: Some(location),
        jsx_text: true,
    })
}

fn node_text<'a>(node: tree_sitter::Node<'_>, source: &'a str) -> &'a str {
    node.utf8_text(source.as_bytes()).unwrap_or("")
}

fn collect_nodes<'tree>(root: tree_sitter::Node<'tree>) -> Vec<tree_sitter::Node<'tree>> {
    let mut nodes = Vec::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        nodes.push(node);
        let mut cursor = node.walk();
        let children: Vec<_> = node.named_children(&mut cursor).collect();
        for child in children.into_iter().rev() {
            stack.push(child);
        }
    }
    nodes
}

fn static_string_content(node: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    if node.kind() != "string" {
        return None;
    }
    let raw = node_text(node, source);
    if raw.len() < 2 {
        return None;
    }
    let quote = raw.as_bytes()[0];
    if !matches!(quote, b'\'' | b'"') || raw.as_bytes()[raw.len() - 1] != quote {
        return None;
    }
    let inner = &raw[1..raw.len() - 1];
    // Escaped module specifiers are rare and easy to misread; treating them
    // as non-static is safer than inventing a path the runtime may not use.
    if inner.contains('\\') {
        return None;
    }
    Some(inner.to_string())
}

fn static_template_content(node: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    if node.kind() != "template_string" {
        return None;
    }
    let mut cursor = node.walk();
    if node
        .named_children(&mut cursor)
        .any(|child| child.kind() == "template_substitution")
    {
        return None;
    }
    let raw = node_text(node, source);
    if raw.len() < 2 || !raw.starts_with('`') || !raw.ends_with('`') {
        return None;
    }
    let inner = &raw[1..raw.len() - 1];
    if inner.contains('\\') {
        return None;
    }
    Some(inner.to_string())
}

fn static_string_like_content(node: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    static_string_content(node, source).or_else(|| static_template_content(node, source))
}

fn first_static_string_argument(node: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    let arguments = node.child_by_field_name("arguments")?;
    if arguments.kind() != "arguments" {
        return None;
    }
    let mut cursor = arguments.walk();
    for child in arguments.named_children(&mut cursor) {
        if child.kind() == "comment" {
            continue;
        }
        return static_string_like_content(child, source);
    }
    None
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CollectedImport {
    spec: String,
    /// `import type`, `export type { … } from`, or a named list whose
    /// bindings are all `type` / `typeof`. This is not a runtime import.
    type_only: bool,
}

fn push_project_spec(specs: &mut Vec<CollectedImport>, spec: String, type_only: bool) {
    // Root-absolute and URL imports stay out of the module extractor.
    // HTML script src values take that path separately. Bare specifiers
    // are kept so a root tsconfig alias can map them; unmatched packages
    // are dropped later and are not gaps.
    if spec.contains("://") || spec.starts_with("//") || spec.starts_with('/') {
        return;
    }
    specs.push(CollectedImport { spec, type_only });
}

/// Statement-level `import type` or `export type`. The keyword is an
/// unnamed child after `import` or `export` and before the clause. A
/// binding whose name is `type` is an identifier, not this keyword.
fn leading_type_modifier(node: tree_sitter::Node<'_>, source: &str) -> bool {
    let mut cursor = node.walk();
    let mut saw_introducer = false;
    for child in node.children(&mut cursor) {
        if child.kind() == "comment" {
            continue;
        }
        if !child.is_named() {
            let text = node_text(child, source);
            if !saw_introducer && matches!(text, "import" | "export") {
                saw_introducer = true;
                continue;
            }
            if saw_introducer && matches!(text, "type" | "typeof") {
                return true;
            }
            if saw_introducer {
                return false;
            }
            continue;
        }
        if saw_introducer {
            return false;
        }
    }
    false
}

fn specifier_is_type_only(node: tree_sitter::Node<'_>, source: &str) -> bool {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if child.kind() == "comment" {
            continue;
        }
        if child.is_named() {
            return false;
        }
        return matches!(node_text(child, source), "type" | "typeof");
    }
    false
}

/// True when every imported or exported binding in the clause is type-only.
/// A default identifier or namespace import is a value binding.
fn bindings_are_type_only(node: tree_sitter::Node<'_>, source: &str) -> bool {
    let mut saw_binding = false;
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "import_specifier" | "export_specifier" => {
                saw_binding = true;
                if !specifier_is_type_only(child, source) {
                    return false;
                }
            }
            "named_imports" | "export_clause" => {
                if !bindings_are_type_only(child, source) {
                    return false;
                }
                saw_binding = true;
            }
            "namespace_import" | "identifier" => return false,
            _ => {}
        }
    }
    saw_binding
}

fn import_is_type_only(node: tree_sitter::Node<'_>, source: &str) -> bool {
    if leading_type_modifier(node, source) {
        return true;
    }
    let mut cursor = node.walk();
    let clauses: Vec<_> = node
        .named_children(&mut cursor)
        .filter(|child| matches!(child.kind(), "import_clause" | "export_clause"))
        .collect();
    clauses
        .into_iter()
        .any(|child| bindings_are_type_only(child, source))
}

fn syntax_collected_imports(root: tree_sitter::Node<'_>, source: &str) -> Vec<CollectedImport> {
    let mut specs = Vec::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        match node.kind() {
            "import_statement" | "export_statement" => {
                let mut cursor = node.walk();
                let source_node = node.child_by_field_name("source").or_else(|| {
                    node.named_children(&mut cursor)
                        .find(|child| child.kind() == "import_require_clause")
                        .and_then(|clause| clause.child_by_field_name("source"))
                });
                if let Some(source_node) = source_node {
                    if let Some(spec) = static_string_content(source_node, source) {
                        push_project_spec(&mut specs, spec, import_is_type_only(node, source));
                    }
                }
            }
            "call_expression" => {
                if let Some(function) = node.child_by_field_name("function") {
                    let is_import = function.kind() == "import";
                    let is_require =
                        function.kind() == "identifier" && node_text(function, source) == "require";
                    if is_import || is_require {
                        if let Some(spec) = first_static_string_argument(node, source) {
                            push_project_spec(&mut specs, spec, false);
                        }
                    }
                }
            }
            _ => {}
        }
        let mut cursor = node.walk();
        let children: Vec<_> = node.named_children(&mut cursor).collect();
        for child in children.into_iter().rev() {
            stack.push(child);
        }
    }
    specs
}

/// Relative import specifiers from one source file. Bare package names are
/// omitted here; scan decides later whether a root tsconfig maps them.
#[cfg(test)]
pub fn import_specifiers(text: &str) -> Vec<String> {
    let Ok(parsed) = parse_source(text, true) else {
        return Vec::new();
    };
    syntax_collected_imports(parsed.tree.root_node(), text)
        .into_iter()
        .filter(|item| {
            !item.type_only && (item.spec.starts_with("./") || item.spec.starts_with("../"))
        })
        .map(|item| item.spec)
        .collect()
}

fn syntax_declares_symbol(root: tree_sitter::Node<'_>, source: &str, symbol: &str) -> bool {
    collect_nodes(root).into_iter().any(|node| {
        matches!(
            node.kind(),
            "function_declaration"
                | "function_signature"
                | "generator_function_declaration"
                | "class_declaration"
                | "abstract_class_declaration"
                | "interface_declaration"
                | "type_alias_declaration"
                | "enum_declaration"
                | "variable_declarator"
                | "method_definition"
                | "method_signature"
                | "abstract_method_signature"
                | "public_field_definition"
                | "property_signature"
        ) && node
            .child_by_field_name("name")
            .is_some_and(|name| node_text(name, source) == symbol)
    })
}

fn rust_source(relative_path: &str, language: Option<&str>) -> bool {
    match language {
        Some(language) => language.eq_ignore_ascii_case("rust") || language.eq_ignore_ascii_case("rs"),
        None => Path::new(relative_path).extension().is_some_and(|ext| ext == "rs"),
    }
}

pub fn source_language_supported(relative_path: &str, language: Option<&str>) -> bool {
    if rust_source(relative_path, language) {
        return true;
    }
    if let Some(language) = language {
        return matches!(
            language.to_ascii_lowercase().as_str(),
            "typescript"
                | "javascript"
                | "ts"
                | "tsx"
                | "js"
                | "jsx"
                | "mts"
                | "cts"
                | "mjs"
                | "cjs"
        );
    }
    Path::new(relative_path)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| SOURCE_EXTENSIONS.contains(&extension))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SourceSymbolLookup {
    Found,
    NotFound,
    Ambiguous,
    Unparseable,
    Unsupported,
}

fn uses_tsx_for_language(relative_path: &str, language: Option<&str>) -> bool {
    let language = language.map(str::to_ascii_lowercase);
    if language
        .as_deref()
        .is_some_and(|language| matches!(language, "tsx" | "jsx"))
    {
        return true;
    }
    if uses_tsx_grammar(relative_path) {
        return true;
    }
    let has_source_extension = Path::new(relative_path)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| SOURCE_EXTENSIONS.contains(&extension));
    if has_source_extension {
        return false;
    }
    language
        .as_deref()
        .is_some_and(|language| matches!(language, "javascript" | "js" | "mjs" | "cjs"))
}

// Parse declarations, not comments, strings, call sites or macro bodies.
// A bare name with more than one declaration is ambiguous, not a verified anchor.
fn lookup_rust_symbol(text: &str, symbol: &str) -> SourceSymbolLookup {
    use syn::visit::{self, Visit};

    struct Counter<'a> {
        name: &'a str,
        matches: usize,
    }
    impl Counter<'_> {
        fn record(&mut self, ident: &syn::Ident) {
            if ident == self.name {
                self.matches += 1;
            }
        }
    }
    impl<'ast> Visit<'ast> for Counter<'_> {
        fn visit_item(&mut self, item: &'ast syn::Item) {
            let ident = match item {
                syn::Item::Const(node) => &node.ident,
                syn::Item::Enum(node) => &node.ident,
                syn::Item::Fn(node) => &node.sig.ident,
                syn::Item::Mod(node) => &node.ident,
                syn::Item::Static(node) => &node.ident,
                syn::Item::Struct(node) => &node.ident,
                syn::Item::Trait(node) => &node.ident,
                syn::Item::Type(node) => &node.ident,
                syn::Item::Union(node) => &node.ident,
                _ => return visit::visit_item(self, item),
            };
            self.record(ident);
            visit::visit_item(self, item);
        }
        fn visit_impl_item_fn(&mut self, method: &'ast syn::ImplItemFn) {
            self.record(&method.sig.ident);
            visit::visit_impl_item_fn(self, method);
        }
    }

    if syn::parse_str::<syn::Ident>(symbol).is_err() {
        return SourceSymbolLookup::Unsupported;
    }
    let Ok(file) = syn::parse_file(text) else {
        return SourceSymbolLookup::Unparseable;
    };
    let mut counter = Counter { name: symbol, matches: 0 };
    counter.visit_file(&file);
    match counter.matches {
        0 => SourceSymbolLookup::NotFound,
        1 => SourceSymbolLookup::Found,
        _ => SourceSymbolLookup::Ambiguous,
    }
}

pub fn lookup_source_symbol(
    text: &str,
    relative_path: &str,
    symbol: &str,
    language: Option<&str>,
) -> SourceSymbolLookup {
    if rust_source(relative_path, language) {
        return lookup_rust_symbol(text, symbol);
    }
    if !source_language_supported(relative_path, language) {
        return SourceSymbolLookup::Unsupported;
    }
    let Ok(parsed) = parse_source(text, uses_tsx_for_language(relative_path, language)) else {
        return SourceSymbolLookup::Unparseable;
    };
    if parsed.partial {
        return SourceSymbolLookup::Unparseable;
    }
    // `default` means a default export is present. It is not a search for a
    // declaration whose name is the identifier `default`.
    if symbol == "default" {
        return if module_has_default_export(parsed.tree.root_node(), text) {
            SourceSymbolLookup::Found
        } else {
            SourceSymbolLookup::NotFound
        };
    }
    if syntax_declares_symbol(parsed.tree.root_node(), text, symbol) {
        SourceSymbolLookup::Found
    } else {
        SourceSymbolLookup::NotFound
    }
}

/// Syntax-only presence check for a TypeScript/JavaScript source anchor.
/// Symbols must be declared in the parsed source. This proves only
/// presence in the selected text, never runtime behavior or authenticity.
#[cfg(test)]
pub fn source_declares_symbol(text: &str, relative_path: &str, symbol: &str) -> bool {
    lookup_source_symbol(text, relative_path, symbol, None) == SourceSymbolLookup::Found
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
                let twin =
                    candidate.with_file_name(format!("{}{}", &name[..name.len() - js.len()], ts));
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

fn add_visible_fragment(out: &mut BTreeSet<String>, bytes: &[u8]) {
    let Ok(fragment) = std::str::from_utf8(bytes) else {
        return;
    };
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
        out.extend(
            source_tokens(fragment)
                .into_iter()
                .filter(|token| keep_fact_token(token)),
        );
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
                if depth == 0 {
                    return index + 1;
                }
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
                        if depth < 8
                            && expression_end <= bytes.len()
                            && expression_end > cursor + 1
                            && bytes[expression_end - 1] == b'}'
                        {
                            if let Ok(expression) =
                                std::str::from_utf8(&bytes[cursor + 1..expression_end - 1])
                            {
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
        let boundary = name_start == 0
            || tag_lower[..name_start]
                .chars()
                .last()
                .is_some_and(char::is_whitespace);
        if !boundary {
            continue;
        }
        while let Some(c) = tag_lower[cursor..]
            .chars()
            .next()
            .filter(|c| c.is_whitespace())
        {
            cursor += c.len_utf8();
        }
        if !tag_lower[cursor..].starts_with('=') {
            continue;
        }
        cursor += 1;
        while let Some(c) = tag_lower[cursor..]
            .chars()
            .next()
            .filter(|c| c.is_whitespace())
        {
            cursor += c.len_utf8();
        }
        let Some(quote) = tag_lower[cursor..]
            .chars()
            .next()
            .filter(|c| matches!(c, '"' | '\''))
        else {
            continue;
        };
        cursor += 1;
        let value_start = cursor;
        let rest = &tag_lower[value_start..];
        if let Some(end) = rest.find(quote) {
            let value_end = value_start + end;
            if tag_original.is_char_boundary(value_start)
                && tag_original.is_char_boundary(value_end)
            {
                let value = &tag_original[value_start..value_end];
                if !value.is_empty()
                    && value.chars().count() <= 40
                    && value
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'))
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
    while !text.is_char_boundary(end) {
        end -= 1;
    }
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
            if control_type
                .as_deref()
                .is_some_and(|value| value.eq_ignore_ascii_case("hidden"))
            {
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

fn template_markup_source(node: tree_sitter::Node<'_>, source: &str) -> String {
    let mut out = String::new();
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "string_fragment" | "escape_sequence" | "html_character_reference" => {
                out.push_str(node_text(child, source));
            }
            "template_substitution" => out.push(' '),
            _ => {}
        }
    }
    out
}

fn jsx_attributes(element: tree_sitter::Node<'_>, source: &str) -> Vec<(String, Option<String>)> {
    let mut attributes = Vec::new();
    let mut cursor = element.walk();
    for attribute in element
        .named_children(&mut cursor)
        .filter(|child| child.kind() == "jsx_attribute")
    {
        let mut name = None;
        let mut value = None;
        let mut attribute_cursor = attribute.walk();
        for child in attribute.named_children(&mut attribute_cursor) {
            match child.kind() {
                "property_identifier" if name.is_none() => {
                    name = Some(node_text(child, source).to_string());
                }
                "string" => {
                    value = static_string_content(child, source);
                }
                "jsx_expression" => {
                    let mut expression_cursor = child.walk();
                    let expression_children: Vec<_> =
                        child.named_children(&mut expression_cursor).collect();
                    if let [expression] = expression_children.as_slice() {
                        if expression.kind() == "string" {
                            value = static_string_content(*expression, source);
                        }
                    }
                }
                _ => {}
            }
        }
        if let Some(name) = name {
            attributes.push((name, value));
        }
    }
    attributes
}

fn jsx_static_attributes(element: tree_sitter::Node<'_>, source: &str) -> BTreeMap<String, String> {
    jsx_attributes(element, source)
        .into_iter()
        .filter_map(|(name, value)| value.map(|value| (name.to_ascii_lowercase(), value)))
        .collect()
}

fn valid_control_fact_name(value: &str) -> bool {
    !value.is_empty()
        && value.chars().count() <= 40
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'))
        && !secret_shaped_text(value)
}

fn jsx_control_descriptor(element: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    let name_node = element.child_by_field_name("name")?;
    let kind = node_text(name_node, source);
    if !matches!(kind, "select" | "input" | "button" | "textarea") {
        return None;
    }
    let attributes = jsx_static_attributes(element, source);
    if attributes
        .get("type")
        .is_some_and(|value| value.eq_ignore_ascii_case("hidden"))
    {
        return None;
    }
    let control_name = attributes
        .get("name")
        .or_else(|| attributes.get("id"))
        .filter(|value| valid_control_fact_name(value));
    Some(
        control_name
            .map(|name| format!("{kind}:{name}"))
            .unwrap_or_else(|| kind.to_string()),
    )
}

fn supported_event_name(name: &str) -> Option<&'static str> {
    match name.to_ascii_lowercase().as_str() {
        "change" => Some("change"),
        "click" => Some("click"),
        "submit" => Some("submit"),
        "input" => Some("input"),
        _ => None,
    }
}

fn handler_event_name(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    lower
        .strip_prefix("on")
        .and_then(|event| supported_event_name(event))
}

fn unwrap_expression<'tree>(mut node: tree_sitter::Node<'tree>) -> tree_sitter::Node<'tree> {
    loop {
        if !matches!(
            node.kind(),
            "as_expression"
                | "satisfies_expression"
                | "parenthesized_expression"
                | "non_null_expression"
        ) {
            return node;
        }
        let mut cursor = node.walk();
        let Some(child) = node.named_children(&mut cursor).next() else {
            return node;
        };
        node = child;
    }
}

fn member_property_name(node: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    if node.kind() != "member_expression" {
        return None;
    }
    node.child_by_field_name("property")
        .map(|property| node_text(property, source).to_ascii_lowercase())
}

fn member_object_identifier(node: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    if node.kind() != "member_expression" {
        return None;
    }
    let object = node.child_by_field_name("object")?;
    (object.kind() == "identifier").then(|| node_text(object, source).to_string())
}

fn variable_control_names(
    nodes: &[tree_sitter::Node<'_>],
    source: &str,
) -> BTreeMap<String, String> {
    let mut names_by_variable: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for node in nodes
        .iter()
        .filter(|node| node.kind() == "variable_declarator")
    {
        let Some(name_node) = node.child_by_field_name("name") else {
            continue;
        };
        if name_node.kind() != "identifier" {
            continue;
        }
        let Some(value_node) = node.child_by_field_name("value") else {
            continue;
        };
        let value = unwrap_expression(value_node);
        if value.kind() != "call_expression" {
            continue;
        }
        let Some(function) = value.child_by_field_name("function") else {
            continue;
        };
        if member_property_name(function, source).as_deref() != Some("nameditem") {
            continue;
        }
        if let Some(control_name) = first_static_string_argument(value, source) {
            if valid_control_fact_name(&control_name) {
                names_by_variable
                    .entry(node_text(name_node, source).to_string())
                    .or_default()
                    .insert(control_name);
            }
        }
    }
    names_by_variable
        .into_iter()
        .filter_map(|(variable, names)| {
            (names.len() == 1).then(|| {
                let name = names.into_iter().next().unwrap_or_default();
                (variable, name)
            })
        })
        .collect()
}

fn has_markup_attribute(tag: &str, attr: &str) -> bool {
    let mut offset = 0usize;
    while let Some(pos) = tag[offset..].find(attr).map(|pos| pos + offset) {
        let name_start = pos;
        let mut cursor = pos + attr.len();
        offset = cursor;
        let boundary = name_start == 0
            || tag[..name_start]
                .chars()
                .last()
                .is_some_and(char::is_whitespace);
        if !boundary {
            continue;
        }
        while let Some(c) = tag[cursor..].chars().next().filter(|c| c.is_whitespace()) {
            cursor += c.len_utf8();
        }
        if tag[cursor..].starts_with('=') {
            return true;
        }
    }
    false
}

fn template_inline_events(markup: &str, controls: &BTreeSet<String>) -> BTreeSet<String> {
    let lower = markup.to_ascii_lowercase();
    let mut events = BTreeSet::new();
    for control in controls {
        let mut parts = control.splitn(2, ':');
        let kind = parts.next().unwrap_or("");
        let control_name = parts.next();
        if kind.is_empty() {
            continue;
        }
        let open = format!("<{kind}");
        let mut cursor = 0usize;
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
                .unwrap_or_else(|| byte_window_end(&lower, pos, 300));
            let tag = &lower[pos..end.min(lower.len())];
            let control_matches = control_name.is_none_or(|name| {
                attr_value(tag, tag, "name").as_deref() == Some(name.to_ascii_lowercase().as_str())
                    || attr_value(tag, tag, "id").as_deref()
                        == Some(name.to_ascii_lowercase().as_str())
            });
            if control_matches {
                for event in ["change", "click", "submit", "input"] {
                    if has_markup_attribute(tag, &format!("on{event}")) {
                        events.insert(event.to_string());
                        if let Some(name) = control_name {
                            events.insert(format!("{event}:{name}"));
                        }
                    }
                }
            }
            cursor = end.max(after);
        }
    }
    events
}

fn syntax_event_facts(nodes: &[tree_sitter::Node<'_>], source: &str) -> BTreeSet<String> {
    let variable_names = variable_control_names(nodes, source);
    let mut events = BTreeSet::new();
    for node in nodes {
        match node.kind() {
            "jsx_opening_element" | "jsx_self_closing_element" => {
                let control = jsx_control_descriptor(*node, source);
                let control_name = control
                    .as_deref()
                    .and_then(|control| control.split_once(':').map(|(_, name)| name));
                for (attribute_name, _) in jsx_attributes(*node, source) {
                    if let Some(event) = handler_event_name(&attribute_name) {
                        events.insert(event.to_string());
                        if let Some(name) = control_name {
                            events.insert(format!("{event}:{name}"));
                        }
                    }
                }
            }
            "template_string" => {
                let markup = template_markup_source(*node, source);
                let lower = markup.to_ascii_lowercase();
                let controls = extract_controls(&lower, &markup);
                events.extend(template_inline_events(&markup, &controls));
            }
            "assignment_expression" => {
                let Some(left) = node.child_by_field_name("left") else {
                    continue;
                };
                let Some(property) = member_property_name(left, source) else {
                    continue;
                };
                if let Some(event) = handler_event_name(&property) {
                    events.insert(event.to_string());
                    if let Some(object) = member_object_identifier(left, source) {
                        if let Some(control_name) = variable_names.get(&object) {
                            events.insert(format!("{event}:{control_name}"));
                        }
                    }
                }
            }
            "call_expression" => {
                let Some(function) = node.child_by_field_name("function") else {
                    continue;
                };
                if member_property_name(function, source).as_deref() == Some("addeventlistener") {
                    if let Some(event_name) = first_static_string_argument(*node, source)
                        .as_deref()
                        .and_then(supported_event_name)
                    {
                        events.insert(event_name.to_string());
                        if let Some(object) = member_object_identifier(function, source) {
                            if let Some(control_name) = variable_names.get(&object) {
                                events.insert(format!("{event_name}:{control_name}"));
                            }
                        }
                    }
                }
            }
            "pair" => {
                if let Some(key) = node.child_by_field_name("key") {
                    if key.kind() == "property_identifier" {
                        if let Some(event) = handler_event_name(node_text(key, source)) {
                            events.insert(event.to_string());
                        }
                    }
                }
            }
            _ => {}
        }
    }
    events
}

fn is_json_member_property(node: tree_sitter::Node<'_>, source: &str) -> bool {
    let Some(parent) = node.parent() else {
        return false;
    };
    if parent.kind() != "member_expression" || parent.child_by_field_name("property") != Some(node)
    {
        return false;
    }
    parent
        .child_by_field_name("object")
        .is_some_and(|object| node_text(object, source).eq_ignore_ascii_case("json"))
}

fn add_serialization_identifier_facts(text: &str, out: &mut BTreeSet<String>) {
    let lower = text.to_ascii_lowercase();
    if lower.contains("serialize") || lower.contains("deserialize") {
        for token in source_tokens(text) {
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
}

fn syntax_serialization_facts(nodes: &[tree_sitter::Node<'_>], source: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for node in nodes {
        if !matches!(node.kind(), "identifier" | "property_identifier") {
            continue;
        }
        let text = node_text(*node, source);
        add_serialization_identifier_facts(text, &mut out);
        let lower = text.to_ascii_lowercase();
        if matches!(lower.as_str(), "stringify" | "parse") && is_json_member_property(*node, source)
        {
            out.insert("json".to_string());
        }
    }
    out
}

/// A JSX child whose whole value is a string literal or a template with no
/// substitution. A call argument such as `log("Save")` is not that child.
fn jsx_child_literal(node: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    let parent = node.parent()?;
    if !matches!(parent.kind(), "jsx_element" | "jsx_fragment") {
        return None;
    }
    let mut cursor = node.walk();
    let children: Vec<_> = node
        .named_children(&mut cursor)
        .filter(|child| child.kind() != "comment")
        .collect();
    let [only] = children.as_slice() else {
        return None;
    };
    static_string_like_content(*only, source)
}

fn syntax_visible_control_facts(
    root: tree_sitter::Node<'_>,
    source: &str,
) -> (BTreeSet<String>, BTreeSet<String>) {
    let mut visible = BTreeSet::new();
    let mut controls = BTreeSet::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        match node.kind() {
            "jsx_text" => add_visible_fragment(&mut visible, node_text(node, source).as_bytes()),
            "jsx_expression" => {
                if let Some(literal) = jsx_child_literal(node, source) {
                    add_visible_fragment(&mut visible, literal.as_bytes());
                }
            }
            "template_string" => {
                let markup = template_markup_source(node, source);
                visible.extend(visible_ui_tokens(&markup));
                let lower = markup.to_ascii_lowercase();
                controls.extend(extract_controls(&lower, &markup));
            }
            "jsx_opening_element" | "jsx_self_closing_element" => {
                if let Some(control) = jsx_control_descriptor(node, source) {
                    controls.insert(control);
                }
            }
            _ => {}
        }
        let mut cursor = node.walk();
        let children: Vec<_> = node.named_children(&mut cursor).collect();
        for child in children.into_iter().rev() {
            stack.push(child);
        }
    }
    (visible, controls)
}

#[cfg(test)]
fn structural_facts(text: &str) -> StructuralFacts {
    structural_facts_for_language(text, true)
}

fn structural_facts_from_parsed(parsed: &ParsedSource, text: &str) -> StructuralFacts {
    let root = parsed.tree.root_node();
    let nodes = collect_nodes(root);
    let (visible_tokens, controls) = syntax_visible_control_facts(root, text);
    let events = syntax_event_facts(&nodes, text);
    let serialization = syntax_serialization_facts(&nodes, text);
    StructuralFacts {
        visible_tokens,
        events,
        controls,
        serialization,
    }
}

#[cfg(test)]
fn structural_facts_for_language(text: &str, tsx: bool) -> StructuralFacts {
    parse_source(text, tsx)
        .map(|parsed| structural_facts_from_parsed(&parsed, text))
        .unwrap_or_default()
}

fn uses_tsx_grammar(relative: &str) -> bool {
    relative.ends_with(".tsx")
        || relative.ends_with(".jsx")
        || relative.ends_with(".js")
        || relative.ends_with(".mjs")
        || relative.ends_with(".cjs")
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

fn bounded_join_in_order(values: &[String], max_chars: usize) -> String {
    let mut out = String::new();
    for value in values {
        let needed = value.chars().count() + usize::from(!out.is_empty());
        if out.chars().count() + needed > max_chars {
            break;
        }
        if !out.is_empty() {
            out.push(',');
        }
        out.push_str(value);
    }
    out
}

fn anchor_symbol_text(symbol: &str) -> bool {
    !symbol.trim().is_empty()
        && symbol.chars().count() <= 100
        && !symbol
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '\''))
}

fn binding_name(node: tree_sitter::Node<'_>, source: &str) -> Option<String> {
    let name = node.child_by_field_name("name")?;
    let text = node_text(name, source);
    anchor_symbol_text(text).then(|| text.to_string())
}

fn push_unique(names: &mut Vec<String>, name: String) {
    if !names.iter().any(|existing| existing == &name) {
        names.push(name);
    }
}

fn names_in_declaration(node: tree_sitter::Node<'_>, source: &str, out: &mut Vec<String>) {
    match node.kind() {
        "function_declaration"
        | "generator_function_declaration"
        | "function_signature"
        | "class_declaration"
        | "abstract_class_declaration"
        | "interface_declaration"
        | "type_alias_declaration"
        | "enum_declaration" => {
            if let Some(name) = binding_name(node, source) {
                push_unique(out, name);
            }
        }
        "lexical_declaration" | "variable_declaration" => {
            let mut cursor = node.walk();
            for child in node.named_children(&mut cursor) {
                if child.kind() == "variable_declarator" {
                    if let Some(name) = binding_name(child, source) {
                        push_unique(out, name);
                    }
                }
            }
        }
        _ => {}
    }
}

/// Top-level declaration names, exported local names, and exported
/// functions or classes. A method inside a class is not a module anchor.
fn module_anchor_names(
    root: tree_sitter::Node<'_>,
    source: &str,
) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut top_level = Vec::new();
    let mut exported = Vec::new();
    let mut exported_callables = Vec::new();
    let mut cursor = root.walk();
    for statement in root.named_children(&mut cursor) {
        names_in_declaration(statement, source, &mut top_level);
        if statement.kind() != "export_statement" {
            continue;
        }
        let mut inner = statement.walk();
        for child in statement.named_children(&mut inner) {
            let mut nested = Vec::new();
            let callable = matches!(
                child.kind(),
                "function_declaration"
                    | "generator_function_declaration"
                    | "function_signature"
                    | "class_declaration"
                    | "abstract_class_declaration"
            );
            names_in_declaration(child, source, &mut nested);
            if let Some((name, _)) = named_value_binding(child, source) {
                push_unique(&mut nested, name);
            }
            for name in nested {
                push_unique(&mut top_level, name.clone());
                push_unique(&mut exported, name.clone());
                if callable || named_value_binding(child, source).is_some() {
                    push_unique(&mut exported_callables, name);
                }
            }
            if child.kind() == "export_clause" {
                let mut clause = child.walk();
                for specifier in child.named_children(&mut clause) {
                    if specifier.kind() == "export_specifier" {
                        if let Some(name) = binding_name(specifier, source) {
                            push_unique(&mut exported, name);
                        }
                    }
                }
            }
            if child.kind() == "identifier" {
                let text = node_text(child, source);
                if anchor_symbol_text(text) {
                    push_unique(&mut exported, text.to_string());
                }
            }
        }
    }
    (top_level, exported, exported_callables)
}

fn named_value_binding(node: tree_sitter::Node<'_>, source: &str) -> Option<(String, bool)> {
    match node.kind() {
        "function_expression" | "generator_function" | "class" => {
            binding_name(node, source).map(|name| (name, true))
        }
        _ => None,
    }
}

fn is_default_export(statement: tree_sitter::Node<'_>, source: &str) -> bool {
    if statement.kind() != "export_statement" {
        return false;
    }
    let text = node_text(statement, source).trim_start();
    if text.starts_with("export default") {
        return true;
    }
    let mut cursor = statement.walk();
    for child in statement.named_children(&mut cursor) {
        if child.kind() != "export_clause" {
            continue;
        }
        let mut clause = child.walk();
        for specifier in child.named_children(&mut clause) {
            if specifier.kind() == "export_specifier"
                && specifier
                    .child_by_field_name("alias")
                    .is_some_and(|alias| node_text(alias, source) == "default")
            {
                return true;
            }
        }
    }
    false
}

fn module_has_default_export(root: tree_sitter::Node<'_>, source: &str) -> bool {
    let mut cursor = root.walk();
    for statement in root.named_children(&mut cursor) {
        if is_default_export(statement, source) {
            return true;
        }
    }
    false
}

fn choose_module_anchor(
    root: tree_sitter::Node<'_>,
    source: &str,
    stem: &str,
) -> Option<(String, &'static str)> {
    let (top_level, exported, exported_callables) = module_anchor_names(root, source);
    if top_level.iter().any(|name| name == stem) {
        return Some((stem.to_string(), "stem"));
    }
    let declared = |name: &String| top_level.iter().any(|candidate| candidate == name);
    if let Some(name) = exported_callables.iter().find(|name| declared(name)) {
        return Some((name.clone(), "export"));
    }
    if let Some(name) = exported.iter().find(|name| declared(name)) {
        return Some((name.clone(), "export"));
    }
    if module_has_default_export(root, source) {
        return Some(("default".to_string(), "default"));
    }
    top_level.first().cloned().map(|name| (name, "declaration"))
}

enum SpecClass {
    External,
    Root,
    Relative,
    Bare,
}

fn spec_class(spec: &str) -> SpecClass {
    if spec.contains("://") || spec.starts_with("//") {
        SpecClass::External
    } else if spec.starts_with('/') {
        SpecClass::Root
    } else if spec.starts_with("./") || spec.starts_with("../") {
        SpecClass::Relative
    } else {
        SpecClass::Bare
    }
}

enum ImportDisposition {
    Edge(String),
    Gap(&'static str),
    /// A bare specifier that is not mapped into this tree. Package imports
    /// stay in this state: no edge and no gap.
    Ignore,
}

#[derive(Default)]
struct ModuleAlias {
    /// Directory, relative to the scan root, that `baseUrl` names.
    /// Empty means the scan root. `None` means the config has no baseUrl.
    base_url: Option<PathBuf>,
    patterns: Vec<PathPattern>,
}

struct PathPattern {
    prefix: String,
    suffix: String,
    wildcard: bool,
    replacements: Vec<String>,
}

fn strip_json_comments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                out.push(c);
                while let Some(inner) = chars.next() {
                    out.push(inner);
                    if inner == '\\' {
                        if let Some(escaped) = chars.next() {
                            out.push(escaped);
                        }
                    } else if inner == '"' {
                        break;
                    }
                }
            }
            '/' => match chars.peek() {
                Some('/') => {
                    chars.next();
                    for skipped in chars.by_ref() {
                        if skipped == '\n' {
                            out.push('\n');
                            break;
                        }
                    }
                }
                Some('*') => {
                    chars.next();
                    let mut previous = '\0';
                    for skipped in chars.by_ref() {
                        if previous == '*' && skipped == '/' {
                            break;
                        }
                        previous = skipped;
                    }
                }
                _ => out.push(c),
            },
            _ => out.push(c),
        }
    }
    out
}

fn strip_trailing_commas(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == ',' {
            let mut look = chars.clone();
            while look.peek().is_some_and(|next| next.is_whitespace()) {
                look.next();
            }
            if look.peek().is_some_and(|next| matches!(next, '}' | ']')) {
                continue;
            }
        }
        out.push(c);
    }
    out
}

fn config_base_path(base_url: &str) -> Option<PathBuf> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == "./" {
        return Some(PathBuf::new());
    }
    if trimmed.starts_with('/') || trimmed.contains(':') || trimmed.contains('\\') {
        return None;
    }
    normalize(Path::new(""), trimmed)
}

fn load_module_alias(root: &Path, warnings: &mut Vec<String>) -> ModuleAlias {
    for name in ["tsconfig.json", "jsconfig.json"] {
        let path = root.join(name);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                warnings.push(format!("scan: skipped {name}: symlink"));
                return ModuleAlias::default();
            }
            Ok(metadata) if metadata.is_file() && metadata.len() > 1024 * 1024 => {
                warnings.push(format!("scan: skipped {name}: larger than 1 MiB"));
                return ModuleAlias::default();
            }
            Ok(metadata) if metadata.is_file() => {
                return read_module_alias(&path, name, warnings);
            }
            Ok(_) => return ModuleAlias::default(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                warnings.push(format!("scan: skipped {name}: {error}"));
                return ModuleAlias::default();
            }
        }
    }
    ModuleAlias::default()
}

fn read_module_alias(path: &Path, name: &str, warnings: &mut Vec<String>) -> ModuleAlias {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            warnings.push(format!("scan: skipped {name}: {error}"));
            return ModuleAlias::default();
        }
    };
    let json_text = strip_trailing_commas(&strip_json_comments(&text));
    let value: Value = match serde_json::from_str(&json_text) {
        Ok(value) => value,
        Err(error) => {
            warnings.push(format!("scan: skipped {name}: {error}"));
            return ModuleAlias::default();
        }
    };
    let Some(options) = value
        .get("compilerOptions")
        .filter(|options| options.is_object())
    else {
        return ModuleAlias::default();
    };
    let base_url = match options.get("baseUrl").and_then(Value::as_str) {
        Some(base_url) => match config_base_path(base_url) {
            Some(path) => Some(path),
            None => {
                warnings.push(format!(
                    "scan: ignored {name} baseUrl: escapes the selected root or is absolute"
                ));
                None
            }
        },
        None => None,
    };
    let mut patterns = Vec::new();
    if let Some(paths) = options.get("paths").and_then(Value::as_object) {
        for (pattern, targets) in paths {
            if pattern.matches('*').count() > 1 {
                warnings.push(format!(
                    "scan: ignored {name} path pattern with more than one *"
                ));
                continue;
            }
            let wildcard = pattern.contains('*');
            let (prefix, suffix) = if wildcard {
                pattern.split_once('*').unwrap_or((pattern.as_str(), ""))
            } else {
                (pattern.as_str(), "")
            };
            let Some(targets) = targets.as_array() else {
                continue;
            };
            let replacements: Vec<String> = targets
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .filter(|target| !target.is_empty() && target.chars().count() <= 300)
                .collect();
            if replacements.is_empty() {
                continue;
            }
            patterns.push(PathPattern {
                prefix: prefix.to_string(),
                suffix: suffix.to_string(),
                wildcard,
                replacements,
            });
        }
    }
    patterns.sort_by_key(|pattern| std::cmp::Reverse(pattern.prefix.len()));
    ModuleAlias { base_url, patterns }
}

fn alias_capture<'a>(pattern: &PathPattern, spec: &'a str) -> Option<&'a str> {
    if !pattern.wildcard {
        return (spec == pattern.prefix).then_some("");
    }
    let rest = spec.strip_prefix(&pattern.prefix)?;
    rest.strip_suffix(&pattern.suffix)
}

enum AliasTarget {
    Inside(PathBuf),
    Escaped,
}

fn alias_targets(alias: &ModuleAlias, spec: &str) -> Option<Vec<AliasTarget>> {
    let pattern = alias
        .patterns
        .iter()
        .find(|pattern| alias_capture(pattern, spec).is_some())?;
    let capture = alias_capture(pattern, spec)?;
    let base = alias.base_url.clone().unwrap_or_default();
    Some(
        pattern
            .replacements
            .iter()
            .map(|replacement| {
                let replaced = if pattern.wildcard {
                    replacement.replacen('*', capture, 1)
                } else {
                    replacement.clone()
                };
                match normalize(&base, &replaced) {
                    Some(path) => AliasTarget::Inside(path),
                    None => AliasTarget::Escaped,
                }
            })
            .collect(),
    )
}

fn dispose_import(
    root: &Path,
    relatives: &BTreeMap<PathBuf, (String, String)>,
    dropped: &std::collections::HashSet<String>,
    from_dir: &Path,
    spec: &str,
    alias: &ModuleAlias,
) -> ImportDisposition {
    if matches!(spec_class(spec), SpecClass::Bare) {
        return dispose_bare(root, relatives, dropped, spec, alias);
    }
    if spec.contains('?') || spec.contains('#') {
        return ImportDisposition::Gap("unresolved");
    }
    let candidate = match spec_class(spec) {
        SpecClass::External => return ImportDisposition::Gap("external"),
        SpecClass::Root => match normalize(Path::new(""), spec.trim_start_matches('/')) {
            Some(path) => path,
            None => return ImportDisposition::Gap("escaped"),
        },
        SpecClass::Relative | SpecClass::Bare => match normalize(from_dir, spec) {
            Some(path) => path,
            None => return ImportDisposition::Gap("escaped"),
        },
    };
    match resolve_file(root, &candidate) {
        Some(resolved) => match relatives.get(&resolved) {
            Some((to_relative, _)) if dropped.contains(to_relative) => {
                ImportDisposition::Gap("dropped")
            }
            Some((to_relative, _)) => ImportDisposition::Edge(to_relative.clone()),
            None => ImportDisposition::Gap("non-module"),
        },
        None => ImportDisposition::Gap("unresolved"),
    }
}

fn dispose_bare(
    root: &Path,
    relatives: &BTreeMap<PathBuf, (String, String)>,
    dropped: &std::collections::HashSet<String>,
    spec: &str,
    alias: &ModuleAlias,
) -> ImportDisposition {
    if spec.contains('?') || spec.contains('#') {
        return ImportDisposition::Ignore;
    }
    if let Some(targets) = alias_targets(alias, spec) {
        return disposition_for_targets(root, relatives, dropped, &targets);
    }
    if let Some(base) = &alias.base_url {
        if let Some(candidate) = normalize(base, spec) {
            return match resolve_file(root, &candidate) {
                Some(resolved) => match relatives.get(&resolved) {
                    Some((to_relative, _)) if dropped.contains(to_relative) => {
                        ImportDisposition::Gap("dropped")
                    }
                    Some((to_relative, _)) => ImportDisposition::Edge(to_relative.clone()),
                    None => ImportDisposition::Gap("non-module"),
                },
                None => ImportDisposition::Ignore,
            };
        }
    }
    ImportDisposition::Ignore
}

fn disposition_for_targets(
    root: &Path,
    relatives: &BTreeMap<PathBuf, (String, String)>,
    dropped: &std::collections::HashSet<String>,
    targets: &[AliasTarget],
) -> ImportDisposition {
    let mut saw_non_module = false;
    let mut saw_dropped = false;
    let mut saw_escaped = false;
    for target in targets {
        let AliasTarget::Inside(candidate) = target else {
            saw_escaped = true;
            continue;
        };
        if let Some(resolved) = resolve_file(root, candidate) {
            match relatives.get(&resolved) {
                Some((to_relative, _)) if dropped.contains(to_relative) => saw_dropped = true,
                Some((to_relative, _)) => return ImportDisposition::Edge(to_relative.clone()),
                None => saw_non_module = true,
            }
        }
    }
    if saw_non_module {
        ImportDisposition::Gap("non-module")
    } else if saw_dropped {
        ImportDisposition::Gap("dropped")
    } else if saw_escaped {
        ImportDisposition::Gap("escaped")
    } else {
        ImportDisposition::Gap("unresolved")
    }
}

fn gap_entry(spec: &str, reason: &str) -> Option<String> {
    if spec.is_empty() || spec.chars().count() > 180 {
        return None;
    }
    if spec
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, ',' | '=' | '"' | '\''))
    {
        return None;
    }
    Some(format!("{spec}={reason}"))
}

fn record_gap(
    gaps: &mut BTreeMap<String, Vec<String>>,
    warnings: &mut Vec<String>,
    from_relative: &str,
    spec: &str,
    reason: &'static str,
) {
    match gap_entry(spec, reason) {
        Some(entry) => {
            let list = gaps.entry(from_relative.to_string()).or_default();
            if !list.contains(&entry) {
                list.push(entry);
            }
        }
        None => warnings.push(format!(
            "scan: {from_relative} import cannot be stored as a scan.unresolved gap ({reason})"
        )),
    }
}

fn starts_with_ignore_ascii(text: &str, prefix: &str) -> bool {
    let mut chars = text.chars();
    prefix.chars().all(|expected| {
        chars
            .next()
            .is_some_and(|c| c.eq_ignore_ascii_case(&expected))
    })
}

fn html_script_srcs(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut index = 0;
    while index < text.len() {
        if !text.is_char_boundary(index) {
            index += 1;
            continue;
        }
        let rest = &text[index..];
        if let Some(comment) = rest.strip_prefix("<!--") {
            match comment.find("-->") {
                Some(end) => {
                    index += 4 + end + 3;
                    continue;
                }
                None => break,
            }
        }
        let boundary = starts_with_ignore_ascii(rest, "<script")
            && rest
                .chars()
                .nth("<script".chars().count())
                .is_some_and(|c| c.is_whitespace() || c == '>' || c == '/');
        if !boundary {
            index += rest.chars().next().map(|c| c.len_utf8()).unwrap_or(1);
            continue;
        }
        let Some(tag_end) = html_tag_end(rest) else {
            break;
        };
        let tag = &rest[..tag_end];
        if script_tag_is_code(tag) {
            if let Some(src) = script_src_attribute(tag) {
                if !out.contains(&src) {
                    out.push(src);
                }
            }
        }
        index += tag_end;
    }
    out
}

fn html_tag_end(tag: &str) -> Option<usize> {
    let mut quote = None;
    for (offset, c) in tag.char_indices().skip(1) {
        if let Some(open) = quote {
            if c == open {
                quote = None;
            }
            continue;
        }
        match c {
            '"' | '\'' => quote = Some(c),
            '>' => return Some(offset + c.len_utf8()),
            _ => {}
        }
    }
    None
}

fn script_tag_is_code(tag: &str) -> bool {
    let Some(value) = html_attribute(tag, "type") else {
        return true;
    };
    let value = value.trim();
    value.is_empty()
        || value.eq_ignore_ascii_case("module")
        || value.eq_ignore_ascii_case("text/javascript")
        || value.eq_ignore_ascii_case("application/javascript")
}

fn script_src_attribute(tag: &str) -> Option<String> {
    let value = html_attribute(tag, "src")?;
    if value.is_empty() || value.chars().count() > 300 {
        return None;
    }
    Some(value)
}

fn html_attribute(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let needle = format!("{name}=");
    let mut search_from = 0;
    while let Some(found) = lower[search_from..].find(&needle) {
        let absolute = search_from + found;
        let boundary_ok = absolute == 0
            || lower.as_bytes()[absolute - 1].is_ascii_whitespace()
            || lower.as_bytes()[absolute - 1] == b'<';
        if !boundary_ok {
            search_from = absolute + needle.len();
            continue;
        }
        let value_at = absolute + needle.len();
        let bytes = tag.as_bytes();
        if value_at >= bytes.len() {
            return None;
        }
        let quote = bytes[value_at];
        if quote == b'"' || quote == b'\'' {
            let rest = &tag[value_at + 1..];
            let end = rest.find(quote as char)?;
            return Some(rest[..end].to_string());
        }
        let rest = &tag[value_at..];
        let end = rest
            .find(|c: char| c.is_whitespace() || c == '>')
            .unwrap_or(rest.len());
        return Some(rest[..end].to_string());
    }
    None
}

/// Scan `root` and emit a draft bundle as JSON. The snapshot is a single
/// version whose every edge is `inferred` — nothing here is confirmed
/// mapping until a reviewer says so.
#[cfg(test)]
pub fn scan(root: &Path, snapshot_id: &str) -> Result<Value, String> {
    let (bundle, warnings) = scan_with_warnings(root, snapshot_id)?;
    for warning in warnings {
        eprintln!("{warning}");
    }
    Ok(bundle)
}

pub fn scan_with_warnings(root: &Path, snapshot_id: &str) -> Result<(Value, Vec<String>), String> {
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

    let mut relatives: BTreeMap<PathBuf, (String, String)> = BTreeMap::new();
    for file in &files {
        let relative_path = file.strip_prefix(root).map_err(|e| e.to_string())?;
        let native_relative = relative_path.to_str().ok_or("non-UTF-8 path")?.to_string();
        let mut parts = Vec::new();
        for component in relative_path.components() {
            match component {
                Component::Normal(part) => {
                    parts.push(part.to_str().ok_or("non-UTF-8 path")?.to_string())
                }
                Component::CurDir => {}
                _ => return Err("scanned relative path contains an unsupported component".into()),
            }
        }
        relatives.insert(file.clone(), (native_relative, parts.join("/")));
    }

    let valid_symbol = |symbol: &str| {
        !symbol.trim().is_empty()
            && symbol.chars().count() <= 100
            && !symbol
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '\''))
    };
    let mut skipped = Vec::new();
    let mut warnings = Vec::new();
    let mut dropped: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut nodes = Vec::new();
    let mut imports_by_file: BTreeMap<PathBuf, Vec<CollectedImport>> = BTreeMap::new();
    for (file, (relative, link_path)) in &relatives {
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
        });
        if stem == "index" && !parent.is_empty() {
            node["contextLabel"] = json!(parent);
        }
        let text =
            fs::read_to_string(file).map_err(|e| format!("cannot read {}: {e}", file.display()))?;
        let parsed = parse_source(&text, uses_tsx_grammar(relative)).ok();
        if parsed.is_none() {
            warnings.push(format!(
                "scan: no parse tree produced for {relative}; structural facts and imports omitted"
            ));
        }
        let parse_partial = parsed.as_ref().map(|parsed| parsed.partial).unwrap_or(true);
        imports_by_file.insert(
            file.clone(),
            parsed
                .as_ref()
                .map(|parsed| syntax_collected_imports(parsed.tree.root_node(), &text))
                .unwrap_or_default(),
        );
        let facts = parsed
            .as_ref()
            .map(|parsed| structural_facts_from_parsed(parsed, &text))
            .unwrap_or_default();
        let anchor = if parse_partial {
            None
        } else {
            parsed
                .as_ref()
                .and_then(|parsed| choose_module_anchor(parsed.tree.root_node(), &text, stem))
        };
        let symbol_basis = if parse_partial {
            "unparsed"
        } else if let Some((_, basis)) = &anchor {
            *basis
        } else {
            "absent"
        };
        // A declaration fallback is a real name and a weak module anchor.
        // Keep the basis visible and omit codeLinks so validate cannot
        // report that name as a resolved module entry.
        if let Some((symbol, basis)) = &anchor {
            if *basis != "declaration" {
                node["codeLinks"] = json!([{
                    "path": link_path,
                    "symbol": symbol,
                    "language": language,
                    "revision": snapshot_id,
                }]);
            }
        }
        let mut plugin_data = serde_json::Map::new();
        plugin_data.insert("scan.extractor".into(), json!("typescript-parser-v2"));
        plugin_data.insert("scan.symbolbasis".into(), json!(symbol_basis));
        if let Some(parsed) = parsed.as_ref() {
            if parsed.jsx_text {
                plugin_data.insert("scan.parse".into(), json!("jsx-text"));
            } else if parsed.partial {
                plugin_data.insert("scan.parse".into(), json!("partial"));
            }
            if let Some(location) = &parsed.parse_location {
                plugin_data.insert("scan.parselocation".into(), json!(location));
            }
        } else if parse_partial {
            plugin_data.insert("scan.parse".into(), json!("partial"));
        }
        for (key, values, max) in [
            ("scan.visibletext", &facts.visible_tokens, 360),
            ("scan.controls", &facts.controls, 240),
            ("scan.events", &facts.events, 240),
            ("scan.serialization", &facts.serialization, 240),
        ] {
            let value = bounded_join(values, max);
            if !value.is_empty() {
                plugin_data.insert(key.into(), json!(value));
            }
        }
        node["pluginData"] = Value::Object(plugin_data);
        nodes.push(node);
    }

    if nodes.is_empty() {
        return Err(format!(
            "every discovered module was skipped ({}); no draft produced: {}",
            skipped.len(),
            skipped.join("; ")
        ));
    }

    let alias = load_module_alias(root, &mut warnings);

    let mut page_scripts = Vec::new();
    let index_html = root.join("index.html");
    match fs::symlink_metadata(&index_html) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            warnings.push("scan: skipped index.html: symlink".to_string());
        }
        Ok(metadata) if metadata.is_file() && metadata.len() > 1024 * 1024 => {
            warnings.push("scan: skipped index.html: larger than 1 MiB".to_string());
        }
        Ok(metadata) if metadata.is_file() => match fs::read_to_string(&index_html) {
            Ok(text) => {
                page_scripts = html_script_srcs(&text);
                if module_id("index.html").chars().count() <= 128 {
                    nodes.push(json!({
                            "id": module_id("index.html"),
                            "label": "index",
                            "kind": "component",
                            "contextLabel": "preview page",
                            "description": "Scanned preview page — unconfirmed entry scripts, not a confirmed surface.",
                            "pluginData": {
                                "scan.extractor": "html-script-v1",
                                "scan.page": "index.html",
                                "scan.symbolbasis": "absent",
                            },
                        }));
                } else {
                    warnings.push(
                        "scan: skipped index.html: node id would exceed 128 characters".to_string(),
                    );
                    page_scripts.clear();
                }
            }
            Err(error) => warnings.push(format!("scan: skipped index.html: {error}")),
        },
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => warnings.push(format!("scan: skipped index.html: {error}")),
    }

    let mut edges = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut gaps: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut sites = Vec::new();
    for (file, (from_relative, _)) in &relatives {
        if dropped.contains(from_relative) {
            continue;
        }
        let imports = imports_by_file
            .get(file)
            .ok_or_else(|| format!("missing scanned imports for {}", file.display()))?;
        let dir = Path::new(from_relative)
            .parent()
            .unwrap_or(Path::new(""))
            .to_path_buf();
        sites.push((from_relative.clone(), dir, imports.clone()));
    }
    if nodes
        .iter()
        .any(|node| node["id"] == module_id("index.html"))
    {
        sites.push((
            "index.html".to_string(),
            PathBuf::new(),
            page_scripts
                .into_iter()
                .map(|spec| CollectedImport {
                    spec,
                    type_only: false,
                })
                .collect(),
        ));
    }
    for (from_relative, dir, specs) in sites {
        let value_specs: BTreeSet<String> = specs
            .iter()
            .filter(|import| !import.type_only)
            .map(|import| import.spec.clone())
            .collect();
        for import in specs {
            if import.type_only
                && !import.spec.contains('?')
                && !import.spec.contains('#')
            {
                if value_specs.contains(&import.spec) {
                    continue;
                }
                // A type-only specifier never becomes a dependsOn edge, so
                // confirm cannot store it as a runtime dependency. Resolution
                // only decides whether the specifier is in this tree; an
                // unmapped package stays absent, with no gap. A loader suffix
                // falls through and stays `unresolved`.
                match dispose_import(root, &relatives, &dropped, &dir, &import.spec, &alias) {
                    ImportDisposition::Ignore => {}
                    ImportDisposition::Edge(_) | ImportDisposition::Gap(_) => {
                        record_gap(
                            &mut gaps,
                            &mut warnings,
                            &from_relative,
                            &import.spec,
                            "type-only",
                        );
                    }
                }
                continue;
            }
            let spec = import.spec;
            match dispose_import(root, &relatives, &dropped, &dir, &spec, &alias) {
                ImportDisposition::Ignore => {}
                ImportDisposition::Edge(to_relative) if to_relative != from_relative => {
                    let key = (from_relative.clone(), to_relative.clone());
                    if seen.insert(key) {
                        edges.push(json!({
                            "from": module_id(&from_relative),
                            "to": module_id(&to_relative),
                            "type": "dependsOn",
                            "inferred": true,
                        }));
                    }
                }
                ImportDisposition::Edge(_) => {}
                ImportDisposition::Gap(reason) => {
                    record_gap(&mut gaps, &mut warnings, &from_relative, &spec, reason);
                }
            }
        }
    }
    for node in &mut nodes {
        let Some(id) = node["id"].as_str() else {
            continue;
        };
        let Some(relative) = id.strip_prefix("module:") else {
            continue;
        };
        let Some(entries) = gaps.get(relative) else {
            continue;
        };
        let stored = bounded_join_in_order(entries, 500);
        if stored.is_empty() {
            continue;
        }
        if stored.chars().count()
            < entries
                .iter()
                .map(|entry| entry.chars().count())
                .sum::<usize>()
                + entries.len().saturating_sub(1)
        {
            warnings.push(format!(
                "scan: unresolved import list truncated for {relative}"
            ));
        }
        node["pluginData"]["scan.unresolved"] = json!(stored);
    }

    for skip in &skipped {
        warnings.push(format!("scan: skipped {skip}"));
    }
    Ok((
        json!({
            "schemaVersion": crate::CURRENT_BUNDLE_SCHEMA_VERSION,
            "versions": [{
                "id": snapshot_id,
                "label": "Scanned draft — all links unconfirmed",
                "nodes": nodes,
                "edges": edges,
            }],
        }),
        warnings,
    ))
}

#[derive(Debug, PartialEq, Eq)]
pub struct AppendedScan {
    pub previous_snapshot: Option<String>,
    pub carried_confirmed: usize,
    pub fresh_edges: usize,
}

/// Append one scanned snapshot to an existing bundle. A confirmed edge from
/// the latest snapshot is copied when the same endpoints and type appear
/// again. The earlier snapshot is not rewritten. A new edge stays
/// unconfirmed, and a stale or unresolved decision is not carried forward.
pub fn append_scanned_snapshot(bundle: &mut Value, scanned: &Value) -> Result<AppendedScan, String> {
    let new_version = scanned
        .get("versions")
        .and_then(Value::as_array)
        .and_then(|versions| versions.first())
        .cloned()
        .ok_or("scanned bundle has no snapshot")?;
    let new_id = new_version
        .get("id")
        .and_then(Value::as_str)
        .ok_or("scanned snapshot id must be a string")?
        .to_string();
    if new_id.trim().is_empty() || new_id.chars().count() > 128 {
        return Err(format!("snapshot id {new_id:?} must contain 1 to 128 characters"));
    }
    let versions = bundle
        .get_mut("versions")
        .and_then(Value::as_array_mut)
        .ok_or("bundle versions must be an array")?;
    if versions.iter().any(|version| version["id"].as_str() == Some(new_id.as_str())) {
        return Err(format!("conflict: snapshot {new_id} already exists"));
    }
    let previous = versions.last().cloned();
    let previous_snapshot = previous.as_ref().and_then(|version| version["id"].as_str().map(str::to_string));
    let mut carried_confirmed = 0usize;
    let mut fresh_edges = 0usize;
    let mut version = new_version;
    if let Some(previous) = previous {
        let mut confirmed = BTreeMap::<(String, String, String), Value>::new();
        if let Some(edges) = previous.get("edges").and_then(Value::as_array) {
            for edge in edges {
                if edge.get("confirmation").and_then(|confirmation| confirmation.get("state")).and_then(Value::as_str) != Some("confirmed") {
                    continue;
                }
                let Some(key) = edge_key(edge) else { continue };
                confirmed.insert(key, edge["confirmation"].clone());
            }
        }
        if let Some(edges) = version.get_mut("edges").and_then(Value::as_array_mut) {
            for edge in edges.iter_mut() {
                let Some(key) = edge_key(edge) else {
                    fresh_edges += 1;
                    continue;
                };
                if let Some(confirmation) = confirmed.get(&key) {
                    edge["confirmation"] = confirmation.clone();
                    carried_confirmed += 1;
                } else {
                    fresh_edges += 1;
                }
            }
        }
    } else if let Some(edges) = version.get("edges").and_then(Value::as_array) {
        fresh_edges = edges.len();
    }
    versions.push(version);
    Ok(AppendedScan { previous_snapshot, carried_confirmed, fresh_edges })
}

fn edge_key(edge: &Value) -> Option<(String, String, String)> {
    Some((
        edge.get("from")?.as_str()?.to_string(),
        edge.get("to")?.as_str()?.to_string(),
        edge.get("type")?.as_str()?.to_string(),
    ))
}

#[derive(Debug, PartialEq, Eq)]
pub struct ProjectSync {
    pub status: &'static str,
    pub snapshot: String,
    pub previous_snapshot: Option<String>,
    pub added_nodes: Vec<String>,
    pub removed_nodes: Vec<String>,
    pub added_edges: Vec<(String, String, String)>,
    pub removed_edges: Vec<(String, String, String)>,
    pub carried_confirmed: usize,
    pub fresh_edges: usize,
}

fn node_ids(version: &Value) -> BTreeSet<String> {
    version
        .get("nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|node| node.get("id").and_then(Value::as_str).map(str::to_string))
        .collect()
}

fn edge_ids(version: &Value) -> BTreeSet<(String, String, String)> {
    version
        .get("edges")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(edge_key)
        .collect()
}

struct SnapshotDelta {
    added_nodes: Vec<String>,
    removed_nodes: Vec<String>,
    added_edges: Vec<(String, String, String)>,
    removed_edges: Vec<(String, String, String)>,
}

fn snapshot_delta(previous: Option<&Value>, next: &Value) -> SnapshotDelta {
    let old_nodes = previous.map(node_ids).unwrap_or_default();
    let new_nodes = node_ids(next);
    let old_edges = previous.map(edge_ids).unwrap_or_default();
    let new_edges = edge_ids(next);
    let mut added_nodes: Vec<_> = new_nodes.difference(&old_nodes).cloned().collect();
    let mut removed_nodes: Vec<_> = old_nodes.difference(&new_nodes).cloned().collect();
    let mut added_edges: Vec<_> = new_edges.difference(&old_edges).cloned().collect();
    let mut removed_edges: Vec<_> = old_edges.difference(&new_edges).cloned().collect();
    added_nodes.sort();
    removed_nodes.sort();
    added_edges.sort();
    removed_edges.sort();
    SnapshotDelta { added_nodes, removed_nodes, added_edges, removed_edges }
}

/// Create a project bundle from the first scan, or append a later scan.
/// The previous snapshot is kept. A removed edge is reported and is not
/// copied onto a different pair. Confirmed state travels only with the
/// same endpoints and type.
pub fn project_sync(existing: Option<Value>, scanned: &Value) -> Result<(Value, ProjectSync), String> {
    let new_version = scanned
        .get("versions")
        .and_then(Value::as_array)
        .and_then(|versions| versions.first())
        .ok_or("scanned bundle has no snapshot")?;
    let snapshot = new_version
        .get("id")
        .and_then(Value::as_str)
        .ok_or("scanned snapshot id must be a string")?
        .to_string();
    if existing.is_none() {
        let delta = snapshot_delta(None, new_version);
        let fresh_edges = new_version.get("edges").and_then(Value::as_array).map(|edges| edges.len()).unwrap_or(0);
        return Ok((
            scanned.clone(),
            ProjectSync {
                status: "created",
                snapshot,
                previous_snapshot: None,
                added_nodes: delta.added_nodes,
                removed_nodes: delta.removed_nodes,
                added_edges: delta.added_edges,
                removed_edges: delta.removed_edges,
                carried_confirmed: 0,
                fresh_edges,
            },
        ));
    }
    let mut bundle = existing.unwrap();
    let previous = bundle
        .get("versions")
        .and_then(Value::as_array)
        .and_then(|versions| versions.last())
        .cloned();
    let appended = append_scanned_snapshot(&mut bundle, scanned)?;
    let next = bundle
        .get("versions")
        .and_then(Value::as_array)
        .and_then(|versions| versions.last())
        .ok_or("synced bundle has no snapshot")?;
    let delta = snapshot_delta(previous.as_ref(), next);
    Ok((
        bundle,
        ProjectSync {
            status: "updated",
            snapshot,
            previous_snapshot: appended.previous_snapshot,
            added_nodes: delta.added_nodes,
            removed_nodes: delta.removed_nodes,
            added_edges: delta.added_edges,
            removed_edges: delta.removed_edges,
            carried_confirmed: appended.carried_confirmed,
            fresh_edges: appended.fresh_edges,
        },
    ))
}

fn edge_list(edges: &[(String, String, String)]) -> Value {
    Value::Array(
        edges
            .iter()
            .map(|(from, to, kind)| json!({"from": from, "to": to, "type": kind}))
            .collect(),
    )
}

pub fn agent_packet(bundle: &Value) -> Result<Value, String> {
    let versions = bundle
        .get("versions")
        .and_then(Value::as_array)
        .filter(|versions| !versions.is_empty())
        .ok_or("bundle versions must be a nonempty array")?;
    let latest = versions.last().unwrap();
    let previous = versions.len().checked_sub(2).map(|index| &versions[index]);
    let snapshot = latest.get("id").and_then(Value::as_str).unwrap_or("");
    let delta = snapshot_delta(previous, latest);
    let unconfirmed = latest
        .get("edges")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|edge| edge.get("inferred").and_then(Value::as_bool) == Some(true))
        .filter(|edge| edge.get("confirmation").and_then(|confirmation| confirmation.get("state")).and_then(Value::as_str) != Some("confirmed"))
        .count();
    Ok(json!({
        "schemaVersion": 1,
        "role": "ai-tool-packet",
        "latestSnapshot": snapshot,
        "previousSnapshot": previous.and_then(|version| version.get("id")).and_then(Value::as_str),
        "addedNodes": delta.added_nodes,
        "removedNodes": delta.removed_nodes,
        "addedEdges": edge_list(&delta.added_edges),
        "removedEdges": edge_list(&delta.removed_edges),
        "unconfirmedScanEdges": unconfirmed,
        "limits": "Inferred edges are not confirmed. This packet does not run the project.",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirmed_edge_carries_into_the_next_scan_and_a_new_edge_stays_unconfirmed() {
        let mut bundle = json!({
            "schemaVersion": "1.0.0",
            "versions": [{
                "id": "first",
                "label": "first",
                "nodes": [
                    {"id": "module:a.ts", "label": "a", "kind": "service"},
                    {"id": "module:b.ts", "label": "b", "kind": "service"}
                ],
                "edges": [
                    {"from": "module:a.ts", "to": "module:b.ts", "type": "dependsOn", "inferred": true, "confirmation": {"state": "confirmed", "sinceVersion": "first", "note": "reviewed"}},
                    {"from": "module:b.ts", "to": "module:a.ts", "type": "dependsOn", "inferred": true, "confirmation": {"state": "stale", "sinceVersion": "first"}}
                ]
            }]
        });
        let before = bundle["versions"][0].clone();
        let scanned = json!({
            "schemaVersion": "1.0.0",
            "versions": [{
                "id": "second",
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
        let report = append_scanned_snapshot(&mut bundle, &scanned).unwrap();
        assert_eq!(report.previous_snapshot.as_deref(), Some("first"));
        assert_eq!(report.carried_confirmed, 1);
        assert_eq!(report.fresh_edges, 1);
        assert_eq!(bundle["versions"][0], before);
        let edges = bundle["versions"][1]["edges"].as_array().unwrap();
        assert_eq!(edges[0]["confirmation"]["state"], "confirmed");
        assert_eq!(edges[0]["confirmation"]["sinceVersion"], "first");
        assert_eq!(edges[0]["inferred"], true);
        assert!(edges[1].get("confirmation").is_none());
        assert!(append_scanned_snapshot(&mut bundle, &scanned).unwrap_err().starts_with("conflict:"));
    }

    #[test]
    fn a_new_project_lists_additions_and_a_later_scan_lists_removals() {
        let first = json!({
            "schemaVersion": "1.0.0",
            "versions": [{
                "id": "scan-1",
                "label": "Scanned draft — all links unconfirmed",
                "nodes": [
                    {"id": "module:a.ts", "label": "a", "kind": "service"},
                    {"id": "module:b.ts", "label": "b", "kind": "service"}
                ],
                "edges": [
                    {"from": "module:a.ts", "to": "module:b.ts", "type": "dependsOn", "inferred": true, "confirmation": {"state": "confirmed", "sinceVersion": "scan-1"}}
                ]
            }]
        });
        let (created, created_report) = project_sync(None, &first).unwrap();
        assert_eq!(created_report.status, "created");
        assert_eq!(created_report.added_nodes, vec!["module:a.ts".to_string(), "module:b.ts".to_string()]);
        assert!(created_report.removed_nodes.is_empty());
        assert_eq!(created_report.removed_edges.len(), 0);
        let second = json!({
            "schemaVersion": "1.0.0",
            "versions": [{
                "id": "scan-2",
                "label": "Scanned draft — all links unconfirmed",
                "nodes": [
                    {"id": "module:a.ts", "label": "a", "kind": "service"},
                    {"id": "module:c.ts", "label": "c", "kind": "service"}
                ],
                "edges": [
                    {"from": "module:a.ts", "to": "module:c.ts", "type": "dependsOn", "inferred": true}
                ]
            }]
        });
        let (updated, report) = project_sync(Some(created), &second).unwrap();
        assert_eq!(report.status, "updated");
        assert_eq!(report.added_nodes, vec!["module:c.ts".to_string()]);
        assert_eq!(report.removed_nodes, vec!["module:b.ts".to_string()]);
        assert_eq!(report.added_edges, vec![("module:a.ts".into(), "module:c.ts".into(), "dependsOn".into())]);
        assert_eq!(report.removed_edges, vec![("module:a.ts".into(), "module:b.ts".into(), "dependsOn".into())]);
        assert!(!report.added_nodes.iter().any(|id| id == "module:a.ts"));
        assert!(updated["versions"][1]["edges"][0].get("confirmation").is_none());
        assert_eq!(updated["versions"][0]["edges"][0]["confirmation"]["state"], "confirmed");
        let packet = agent_packet(&updated).unwrap();
        assert_eq!(packet["latestSnapshot"], "scan-2");
        assert_eq!(packet["removedNodes"][0], "module:b.ts");
        assert_eq!(packet["limits"], "Inferred edges are not confirmed. This packet does not run the project.");
    }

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
    fn parser_imports_include_typescript_import_alias() {
        let specs = import_specifiers("import helper = require('./helper');\n");
        assert_eq!(specs, vec!["./helper"]);
    }

    #[test]
    fn parser_imports_skip_magic_comments_before_dynamic_paths() {
        let specs =
            import_specifiers(r#"const lazy = import(/* webpackChunkName: "lazy" */ './lazy');"#);
        assert_eq!(specs, vec!["./lazy"]);
    }

    #[test]
    fn parser_imports_ignore_require_used_as_template_tag() {
        let specs = import_specifiers("const value = require`./tagged`;\n");
        assert_eq!(specs, Vec::<String>::new());
    }

    #[test]
    fn parser_imports_include_substitution_free_template_paths() {
        let specs = import_specifiers(
            r##"
const lazy = import(`./lazy`);
const req = require(`../req`);
const dynamic = import(`./${name}`);
"##,
        );
        assert_eq!(specs, vec!["./lazy", "../req"]);
    }

    #[test]
    fn parser_imports_ignore_comments_regex_division_and_urls() {
        let specs = import_specifiers(
            r#"
import alpha from './alpha';
export { omega } from './omega';
const gamma = require('./gamma');
const delta = import('./delta');
// import hidden from './hidden';
/* import blocked from './blocked'; */
const pattern = /import\('\.\/regex-hidden'\)/;
const ratio = width / 2;
const url = 'https://example.test/x';
"#,
        );
        assert_eq!(specs, vec!["./alpha", "./omega", "./gamma", "./delta"]);
    }

    #[test]
    fn resolves_parent_segments_lexically() {
        let base = Path::new("src/feature");
        assert_eq!(
            normalize(base, "./a.ts"),
            Some(PathBuf::from("src/feature/a.ts"))
        );
        assert_eq!(
            normalize(base, "../shared/b.ts"),
            Some(PathBuf::from("src/shared/b.ts"))
        );
        assert_eq!(
            normalize(Path::new(""), "../outside.ts"),
            None,
            "escaping the tree yields no link"
        );
    }

    #[test]
    fn skipped_long_module_names_do_not_fail_the_remaining_scan() {
        let root = std::env::temp_dir().join(format!("pt-scan-long-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("valid.ts"), "export const valid = true;\n").unwrap();
        std::fs::write(
            root.join(format!("{}.ts", "very-long-name-".repeat(12))),
            "export const skipped = true;\n",
        )
        .unwrap();
        let result = scan(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let bundle = result.expect("valid modules still scan when another module is skipped");
        assert!(bundle["versions"][0]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["id"] == "module:valid.ts"));
    }

    #[test]
    fn scan_with_warnings_returns_skip_warnings_without_printing() {
        let root = std::env::temp_dir().join(format!("pt-scan-warning-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("valid.ts"),
            "export const valid = true;
",
        )
        .unwrap();
        std::fs::write(
            root.join(format!("{}.ts", "very-long-name-".repeat(12))),
            "export const skipped = true;
",
        )
        .unwrap();
        let result = scan_with_warnings(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let (_, warnings) = result.expect("valid modules still scan");
        assert!(
            warnings
                .iter()
                .any(|warning| warning.starts_with("scan: skipped ")
                    && warning.contains("node id would exceed")),
            "{warnings:?}"
        );
    }

    #[test]
    fn scan_marks_parser_v2_and_partial_parse_status() {
        let root = std::env::temp_dir().join(format!("pt-scan-parser-v2-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("valid.ts"),
            "import './component';\nexport const valid = true;\n",
        )
        .unwrap();
        std::fs::write(root.join("component.tsx"), "export const view = <div>\n").unwrap();
        let result = scan(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let bundle = result.expect("partially parseable sources still produce a draft");
        crate::validate(serde_json::to_string(&bundle).unwrap().as_bytes())
            .expect("parser scan bundle validates");
        let nodes = bundle["versions"][0]["nodes"].as_array().unwrap();
        assert!(
            nodes
                .iter()
                .all(|node| node["pluginData"]["scan.extractor"] == "typescript-parser-v2"),
            "{nodes:?}"
        );
        let incomplete = nodes
            .iter()
            .find(|node| node["id"] == "module:component.tsx")
            .expect("component node");
        assert_eq!(incomplete["pluginData"]["scan.parse"], "partial");
        assert_eq!(incomplete["pluginData"]["scan.symbolbasis"], "unparsed");
        assert!(incomplete.get("codeLinks").is_none(), "{incomplete:?}");
        let valid = nodes
            .iter()
            .find(|node| node["id"] == "module:valid.ts")
            .expect("valid node");
        assert!(valid["pluginData"].get("scan.parse").is_none(), "{valid:?}");
        assert_eq!(valid["pluginData"]["scan.symbolbasis"], "stem");
        assert_eq!(valid["codeLinks"][0]["symbol"], "valid");
        assert!(bundle["versions"][0]["edges"]
            .as_array()
            .unwrap()
            .iter()
            .all(|edge| edge["inferred"] == true));
    }

    #[test]
    fn typescript_files_use_typescript_grammar_for_angle_assertions() {
        let root = std::env::temp_dir().join(format!("pt-scan-ts-grammar-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("assertion.ts"),
            "declare const input: unknown;\nconst value = <string>input;\n",
        )
        .unwrap();
        let result = scan(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let bundle = result.expect("TypeScript angle assertion scans");
        let node = bundle["versions"][0]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["id"] == "module:assertion.ts")
            .expect("assertion node");
        assert!(node["pluginData"].get("scan.parse").is_none(), "{node:?}");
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
        assert_eq!(
            bundle["versions"][0]["label"],
            "Scanned draft — all links unconfirmed"
        );
        let app = nodes
            .iter()
            .find(|node| node["id"] == "module:src/app.ts")
            .expect("app");
        assert_eq!(app["codeLinks"][0]["symbol"], "main");
        assert_eq!(app["pluginData"]["scan.symbolbasis"], "export");
        let app_text = std::fs::read_to_string(root.join("src/app.ts")).unwrap();
        assert_eq!(
            lookup_source_symbol(&app_text, "src/app.ts", "main", Some("typescript")),
            SourceSymbolLookup::Found
        );
        assert_eq!(
            lookup_source_symbol(&app_text, "src/app.ts", "app", Some("typescript")),
            SourceSymbolLookup::NotFound
        );
    }

    #[test]
    fn module_anchor_uses_a_declared_name_not_a_nested_method_or_export_alias() {
        let exported_text = "export function main(){ return 1 }\n";
        let exported = parse_source(exported_text, false).unwrap();
        assert_eq!(
            choose_module_anchor(exported.tree.root_node(), exported_text, "app").unwrap(),
            ("main".to_string(), "export")
        );
        let stem = "export const app = 1;\nexport function other(){}\n";
        let parsed = parse_source(stem, false).unwrap();
        assert_eq!(
            choose_module_anchor(parsed.tree.root_node(), stem, "app")
                .unwrap()
                .1,
            "stem"
        );
        let local = "function helper(){}\n";
        let parsed = parse_source(local, false).unwrap();
        assert_eq!(
            choose_module_anchor(parsed.tree.root_node(), local, "app").unwrap(),
            ("helper".to_string(), "declaration")
        );
        let none = "console.log(1)\n";
        let parsed = parse_source(none, false).unwrap();
        assert!(choose_module_anchor(parsed.tree.root_node(), none, "app").is_none());
        let method = "export class City { app(){} }\n";
        let parsed = parse_source(method, false).unwrap();
        assert_eq!(
            choose_module_anchor(parsed.tree.root_node(), method, "app").unwrap(),
            ("City".to_string(), "export")
        );
        let alias = "function main(){}\nexport { main as app }\n";
        let parsed = parse_source(alias, false).unwrap();
        assert_eq!(
            choose_module_anchor(parsed.tree.root_node(), alias, "app").unwrap(),
            ("main".to_string(), "export")
        );
        let preferred = "export const secretName = 1;\nexport function open() {}\n";
        let parsed = parse_source(preferred, false).unwrap();
        assert_eq!(
            choose_module_anchor(parsed.tree.root_node(), preferred, "widget").unwrap(),
            ("open".to_string(), "export")
        );
        let unexported = "const secretName = 1;\nexport function open() {}\n";
        let parsed = parse_source(unexported, false).unwrap();
        assert_eq!(
            choose_module_anchor(parsed.tree.root_node(), unexported, "widget").unwrap(),
            ("open".to_string(), "export")
        );
        let named_default = "export default function App() {}\n";
        let parsed = parse_source(named_default, false).unwrap();
        assert_eq!(
            choose_module_anchor(parsed.tree.root_node(), named_default, "widget").unwrap(),
            ("App".to_string(), "export")
        );
        assert_eq!(
            lookup_source_symbol(named_default, "widget.ts", "default", Some("typescript")),
            SourceSymbolLookup::Found
        );
        assert_eq!(
            lookup_source_symbol(named_default, "widget.ts", "App", Some("typescript")),
            SourceSymbolLookup::Found
        );
        let anonymous = "export default defineConfig()\n";
        let parsed = parse_source(anonymous, false).unwrap();
        assert_eq!(
            choose_module_anchor(parsed.tree.root_node(), anonymous, "vite.config").unwrap(),
            ("default".to_string(), "default")
        );
        let no_default = "console.log(1)\n";
        assert_eq!(
            lookup_source_symbol(no_default, "main.ts", "default", Some("typescript")),
            SourceSymbolLookup::NotFound
        );
    }

    #[test]
    fn jsx_text_ampersand_keeps_the_declared_anchor_and_a_broken_export_does_not() {
        let root = std::env::temp_dir().join(format!("pt-scan-jsx-amp-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let jsx = "import './kept';\nexport function View(){ return <p>& title</p>; }\n";
        let mid = "export function Panel(){ return <p>AI PIPELINE & URBAN</p>; }\n";
        let broken = "import './kept';\nexport function (\n";
        std::fs::write(root.join("View.tsx"), jsx).unwrap();
        std::fs::write(root.join("Panel.tsx"), mid).unwrap();
        std::fs::write(root.join("broken.ts"), broken).unwrap();
        std::fs::write(root.join("kept.ts"), "export const kept = 1;\n").unwrap();
        let result = scan(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let bundle = result.expect("jsx text and a broken export still scan");
        crate::validate(serde_json::to_string(&bundle).unwrap().as_bytes())
            .expect("bundle validates");
        let nodes = bundle["versions"][0]["nodes"].as_array().unwrap();
        let view = nodes
            .iter()
            .find(|node| node["id"] == "module:View.tsx")
            .unwrap();
        let amp = jsx.find('&').unwrap();
        let line = jsx[..amp].bytes().filter(|byte| *byte == b'\n').count() + 1;
        let column = jsx[..amp].chars().rev().take_while(|c| *c != '\n').count() + 1;
        assert_eq!(view["pluginData"]["scan.parse"], "jsx-text");
        assert_eq!(
            view["pluginData"]["scan.parselocation"],
            format!("{line}:{column}")
        );
        assert_eq!(view["pluginData"]["scan.symbolbasis"], "stem");
        assert_eq!(view["codeLinks"][0]["symbol"], "View");
        assert!(!view["pluginData"]["scan.parselocation"]
            .as_str()
            .unwrap()
            .contains('&'));
        assert_eq!(
            lookup_source_symbol(jsx, "View.tsx", "View", Some("typescript")),
            SourceSymbolLookup::Found
        );
        let panel = nodes
            .iter()
            .find(|node| node["id"] == "module:Panel.tsx")
            .unwrap();
        assert_eq!(panel["pluginData"]["scan.parse"], "jsx-text");
        assert_eq!(panel["pluginData"]["scan.symbolbasis"], "stem");
        assert_eq!(panel["codeLinks"][0]["symbol"], "Panel");
        assert_eq!(
            lookup_source_symbol(mid, "Panel.tsx", "Panel", Some("typescript")),
            SourceSymbolLookup::Found
        );
        let broken_node = nodes
            .iter()
            .find(|node| node["id"] == "module:broken.ts")
            .unwrap();
        assert_eq!(broken_node["pluginData"]["scan.parse"], "partial");
        assert_eq!(broken_node["pluginData"]["scan.symbolbasis"], "unparsed");
        assert!(broken_node.get("codeLinks").is_none(), "{broken_node:?}");
        assert!(broken_node["pluginData"]["scan.parselocation"].is_string());
        assert!(!broken_node["pluginData"]["scan.parselocation"]
            .as_str()
            .unwrap()
            .contains("function"));
        assert_eq!(
            lookup_source_symbol(broken, "broken.ts", "View", Some("typescript")),
            SourceSymbolLookup::Unparseable
        );
        let edges = bundle["versions"][0]["edges"].as_array().unwrap();
        assert!(
            edges.iter().any(|edge| edge["from"] == "module:View.tsx"
                && edge["to"] == "module:kept.ts"
                && edge["inferred"] == true),
            "{edges:?}"
        );
    }

    #[test]
    fn declaration_fallback_omits_code_links_and_anonymous_default_is_its_own_anchor() {
        let root = std::env::temp_dir().join(format!("pt-scan-anchors-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("check.ts"), "function assert(){}\n").unwrap();
        std::fs::write(
            root.join("widget.ts"),
            "export const secretName = 1;\nexport function open() {}\n",
        )
        .unwrap();
        std::fs::write(
            root.join("vite.config.ts"),
            "export default defineConfig()\n",
        )
        .unwrap();
        std::fs::write(root.join("main.tsx"), "import App from './widget';\ncreateRoot(document.getElementById('root')).render(App)\n").unwrap();
        let result = scan(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let bundle = result.expect("anchor fixture scans");
        let nodes = bundle["versions"][0]["nodes"].as_array().unwrap();
        let helper = nodes
            .iter()
            .find(|node| node["id"] == "module:check.ts")
            .unwrap();
        assert_eq!(helper["pluginData"]["scan.symbolbasis"], "declaration");
        assert!(helper.get("codeLinks").is_none(), "{helper:?}");
        let widget = nodes
            .iter()
            .find(|node| node["id"] == "module:widget.ts")
            .unwrap();
        assert_eq!(widget["pluginData"]["scan.symbolbasis"], "export");
        assert_eq!(widget["codeLinks"][0]["symbol"], "open");
        let config = nodes
            .iter()
            .find(|node| node["id"] == "module:vite.config.ts")
            .unwrap();
        assert_eq!(config["pluginData"]["scan.symbolbasis"], "default");
        assert_eq!(config["codeLinks"][0]["symbol"], "default");
        assert_eq!(
            lookup_source_symbol(
                "export default defineConfig()\n",
                "vite.config.ts",
                "default",
                Some("typescript")
            ),
            SourceSymbolLookup::Found
        );
        let main = nodes
            .iter()
            .find(|node| node["id"] == "module:main.tsx")
            .unwrap();
        assert_eq!(main["pluginData"]["scan.symbolbasis"], "absent");
        assert!(main.get("codeLinks").is_none(), "{main:?}");
        assert_eq!(
            lookup_source_symbol(
                "import App from './widget';\ncreateRoot(document.getElementById('root')).render(App)\n",
                "main.tsx",
                "default",
                Some("tsx"),
            ),
            SourceSymbolLookup::NotFound
        );
    }

    #[test]
    fn root_tsconfig_aliases_stay_unconfirmed_and_packages_stay_absent() {
        let root = std::env::temp_dir().join(format!("pt-scan-alias-{}", std::process::id()));
        let src = root.join("src");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(
            root.join("tsconfig.json"),
            "{\n  // synthetic\n  \"compilerOptions\": {\n    \"baseUrl\": \".\",\n    \"paths\": {\n      \"@/*\": [\"./*\"],\n    },\n  },\n}\n",
        )
        .unwrap();
        std::fs::write(src.join("b.ts"), "export const b = 1;\n").unwrap();
        std::fs::write(
            src.join("a.ts"),
            "import panel from '@/src/b';\nimport react from 'react';\nimport missing from '@/missing';\nexport const a = panel;\n",
        )
        .unwrap();
        std::fs::write(
            root.join("entry.ts"),
            "import value from 'src/b';\nexport const entry = value;\n",
        )
        .unwrap();
        let ok = scan(&root, "scan").expect("alias fixture scans");
        std::fs::remove_dir_all(&root).ok();
        let edges = ok["versions"][0]["edges"].as_array().unwrap();
        let pairs: Vec<_> = edges
            .iter()
            .map(|edge| {
                (
                    edge["from"].as_str().unwrap(),
                    edge["to"].as_str().unwrap(),
                    edge["inferred"].as_bool().unwrap(),
                )
            })
            .collect();
        assert!(
            pairs.contains(&("module:src/a.ts", "module:src/b.ts", true)),
            "{pairs:?}"
        );
        assert!(
            pairs.contains(&("module:entry.ts", "module:src/b.ts", true)),
            "{pairs:?}"
        );
        assert!(pairs.iter().all(|(_, _, inferred)| *inferred));
        let nodes = ok["versions"][0]["nodes"].as_array().unwrap();
        let importer = nodes
            .iter()
            .find(|node| node["id"] == "module:src/a.ts")
            .unwrap();
        assert_eq!(
            importer["pluginData"]["scan.unresolved"],
            "@/missing=unresolved"
        );
        assert!(!importer["pluginData"]["scan.unresolved"]
            .as_str()
            .unwrap()
            .contains("react"));

        let escaped_root =
            std::env::temp_dir().join(format!("pt-scan-alias-escape-{}", std::process::id()));
        std::fs::create_dir_all(&escaped_root).unwrap();
        std::fs::write(
            escaped_root.join("tsconfig.json"),
            "{\"compilerOptions\":{\"paths\":{\"@/*\":[\"../secret/*\"]}}}\n",
        )
        .unwrap();
        std::fs::write(
            escaped_root.join("inside.ts"),
            "import outside from '@/outside';\nimport react from 'react';\nexport const inside = 1;\n",
        )
        .unwrap();
        let escaped = scan(&escaped_root, "scan").expect("escaped alias scans");
        std::fs::remove_dir_all(&escaped_root).ok();
        assert!(escaped["versions"][0]["edges"]
            .as_array()
            .unwrap()
            .is_empty());
        let inside = escaped["versions"][0]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["id"] == "module:inside.ts")
            .unwrap();
        assert_eq!(inside["pluginData"]["scan.unresolved"], "@/outside=escaped");

        let bare_root =
            std::env::temp_dir().join(format!("pt-scan-alias-none-{}", std::process::id()));
        let bare_src = bare_root.join("src");
        std::fs::create_dir_all(&bare_src).unwrap();
        std::fs::write(bare_src.join("b.ts"), "export const b = 1;\n").unwrap();
        std::fs::write(
            bare_root.join("a.ts"),
            "import panel from '@/src/b';\nexport const a = 1;\n",
        )
        .unwrap();
        let bare = scan(&bare_root, "scan").expect("unconfigured alias scans");
        std::fs::remove_dir_all(&bare_root).ok();
        assert!(bare["versions"][0]["edges"].as_array().unwrap().is_empty());
        let bare_node = bare["versions"][0]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["id"] == "module:a.ts")
            .unwrap();
        assert!(
            bare_node["pluginData"].get("scan.unresolved").is_none(),
            "{bare_node:?}"
        );
    }

    #[test]
    fn unresolved_imports_stay_gaps_and_the_preview_page_links_only_resolved_scripts() {
        let root = std::env::temp_dir().join(format!("pt-scan-gaps-{}", std::process::id()));
        let src = root.join("src");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("index.css"), ".panel{color:black}\n").unwrap();
        std::fs::write(src.join("helper.ts"), "export const helper = 1;\n").unwrap();
        std::fs::write(
            src.join("App.tsx"),
            "export function App(){ return null }\n",
        )
        .unwrap();
        std::fs::write(
            src.join("main.tsx"),
            "import App from './App';\nimport './index.css';\nimport './missing-panel';\nimport helper from './helper?raw';\nexport function mount(){ return App }\n",
        )
        .unwrap();
        std::fs::write(
            root.join("index.html"),
            "<!doctype html><head><title>都市</title></head><body><div id=\"root\"></div>\n<!-- <script type=\"module\" src=\"/src/helper.ts\"></script> -->\n<script type=\"module\" src=\"/src/main.tsx\"></script>\n<script src=\"https://example.test/lib.js\"></script></body>",
        )
        .unwrap();
        let result = scan_with_warnings(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let (bundle, warnings) = result.expect("gap fixture scans");
        crate::validate(serde_json::to_string(&bundle).unwrap().as_bytes())
            .expect("gap bundle validates");
        assert_eq!(
            bundle["versions"][0]["label"],
            "Scanned draft — all links unconfirmed"
        );
        assert!(!bundle["versions"][0]["label"]
            .as_str()
            .unwrap()
            .contains(&root.display().to_string()));
        let nodes = bundle["versions"][0]["nodes"].as_array().unwrap();
        let edges = bundle["versions"][0]["edges"].as_array().unwrap();
        let edge_pairs: Vec<_> = edges
            .iter()
            .map(|edge| (edge["from"].as_str().unwrap(), edge["to"].as_str().unwrap()))
            .collect();
        assert!(
            edge_pairs.contains(&("module:src/main.tsx", "module:src/App.tsx")),
            "{edge_pairs:?}"
        );
        assert!(
            edge_pairs.contains(&("module:index.html", "module:src/main.tsx")),
            "{edge_pairs:?}"
        );
        assert!(
            !edge_pairs
                .iter()
                .any(|(_, to)| *to == "module:src/helper.ts"),
            "{edge_pairs:?}"
        );
        assert!(
            !edge_pairs.iter().any(|(_, to)| to.contains("css")),
            "{edge_pairs:?}"
        );
        let main = nodes
            .iter()
            .find(|node| node["id"] == "module:src/main.tsx")
            .unwrap();
        assert_eq!(main["codeLinks"][0]["symbol"], "mount");
        assert_eq!(main["pluginData"]["scan.symbolbasis"], "export");
        assert_eq!(
            main["pluginData"]["scan.unresolved"],
            "./index.css=non-module,./missing-panel=unresolved,./helper?raw=unresolved"
        );
        let page = nodes
            .iter()
            .find(|node| node["id"] == "module:index.html")
            .unwrap();
        assert!(page.get("codeLinks").is_none(), "{page:?}");
        assert_eq!(page["pluginData"]["scan.page"], "index.html");
        assert_eq!(
            page["pluginData"]["scan.unresolved"],
            "https://example.test/lib.js=external"
        );
        assert!(
            warnings
                .iter()
                .all(|warning| !warning.contains("index.html")),
            "{warnings:?}"
        );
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
        for forbidden in [
            "sk-live-secret-token",
            "secretInternalValue",
            "secretinternal",
            "live",
        ] {
            assert!(
                !rendered.contains(forbidden),
                "{forbidden} leaked in {rendered}"
            );
        }
    }

    #[test]
    fn parser_jsx_control_extraction_does_not_treat_capitalized_components_as_dom_controls() {
        let facts =
            structural_facts(r#"const view = <><Select name="run"/><select name="real"/></>;"#);
        assert!(!facts.controls.contains("select:run"), "{facts:?}");
        assert!(facts.controls.contains("select:real"), "{facts:?}");
    }

    #[test]
    fn parser_jsx_static_expression_attributes_keep_hidden_input_exclusion() {
        let facts = structural_facts(
            r#"const view = <><input type={"hidden"} name="run"/><input type={"text"} name={"ready"}/></>;"#,
        );
        assert!(!facts.controls.contains("input:run"), "{facts:?}");
        assert!(facts.controls.contains("input:ready"), "{facts:?}");
    }

    #[test]
    fn parser_named_control_events_reject_control_characters() {
        let facts = structural_facts(
            "const field = form.elements.namedItem('run\tbad');\nfield.onchange = () => {};\n",
        );
        assert!(
            !facts.events.iter().any(|event| event.contains('\t')),
            "{facts:?}"
        );
    }

    #[test]
    fn parser_duplicate_local_control_names_do_not_misattribute_handlers() {
        let facts = structural_facts(
            r#"
function setupFirst() {
  const field = form.elements.namedItem('first');
  field.onchange = () => {};
}
function setupSecond() {
  const field = form.elements.namedItem('second');
  field.addEventListener('change', save);
}
"#,
        );
        assert!(!facts.events.contains("change:first"), "{facts:?}");
        assert!(!facts.events.contains("change:second"), "{facts:?}");
    }

    #[test]
    fn parser_events_require_syntax_not_string_text() {
        let facts = structural_facts(r#"const note = 'onchange addEventListener("click")';"#);
        assert!(!facts.events.contains("change"), "{facts:?}");
        assert!(!facts.events.contains("click"), "{facts:?}");
    }

    #[test]
    fn parser_jsx_and_dom_events_keep_named_control_association() {
        let facts = structural_facts(
            r#"
const view = <select name="jsxRun" onChange={save}/>;
const runField = form.elements.namedItem('run') as HTMLSelectElement;
runField.onchange = () => {};
document.querySelector('button')?.addEventListener('click', save);
"#,
        );
        assert!(facts.events.contains("change:jsxRun"), "{facts:?}");
        assert!(facts.events.contains("change:run"), "{facts:?}");
        assert!(facts.events.contains("click"), "{facts:?}");
    }

    #[test]
    fn parser_serialization_ignores_comments_strings_and_regex_content() {
        let facts = structural_facts(
            r#"
const pattern = /[a/*]/;
// function serializeCommented(input) { return input; }
const note = 'deserializeStringified';
function serializeFinding(input) { return JSON.stringify(input); }
"#,
        );
        assert!(facts.serialization.contains("finding"), "{facts:?}");
        assert!(facts.serialization.contains("json"), "{facts:?}");
        assert!(!facts.serialization.contains("commented"), "{facts:?}");
        assert!(!facts.serialization.contains("stringified"), "{facts:?}");
    }

    #[test]
    fn parser_visible_text_excludes_plain_function_string_arguments() {
        let facts =
            structural_facts(r#"const fixed = replace('<span>Should not count</span>', value);"#);
        assert!(!facts.visible_tokens.contains("should"), "{facts:?}");
        assert!(!facts.visible_tokens.contains("count"), "{facts:?}");
    }

    #[test]
    fn parser_regex_escape_does_not_hide_later_live_controls() {
        let facts = structural_facts(
            r#"
const pattern = /[a/*]/; const view = `<select name="run"></select>`;
const jsx = <div>{ready && <span>Original runtime reference</span>}<select name="jsxRun" onChange={save}/></div>;
"#,
        );
        assert!(facts.controls.contains("select:run"), "{facts:?}");
        assert!(facts.controls.contains("select:jsxRun"), "{facts:?}");
        assert!(facts.visible_tokens.contains("original"), "{facts:?}");
    }

    #[test]
    fn unicode_before_serialization_code_does_not_break_fact_extraction() {
        let text = format!(
            "{} function serializeFinding(input) {{ return JSON.stringify(input); }}",
            "İ".repeat(300)
        );
        let facts = structural_facts(&text);
        assert!(facts.serialization.contains("finding"));
    }

    #[test]
    fn camel_case_named_controls_keep_event_association() {
        let facts = structural_facts(
            r#"
const markup = `<select name="runId"></select>`;
const runField = form.elements.namedItem('runId') as HTMLSelectElement;
runField.onchange = () => {};
"#,
        );
        assert!(facts.events.contains("change:runId"), "{facts:?}");
    }

    #[test]
    fn unicode_in_unclosed_control_markup_does_not_panic_or_become_live() {
        let text = format!("<select name=\"run\" {}", "İ".repeat(200));
        let facts = structural_facts(&text);
        assert!(!facts.controls.contains("select:run"), "{facts:?}");
    }

    #[test]
    fn control_names_preserve_camel_case_for_token_matching() {
        let facts = structural_facts(r#"<label>Run <select name="runId"></select></label>"#);
        assert!(facts.controls.contains("select:runId"));
    }

    #[test]
    fn comment_stripping_does_not_erase_regexes_or_visible_urls() {
        let facts = structural_facts(
            r#"
const pattern = /[/*]/;
const markup = `<a>https://example.test</a><select name="run"></select>`;
"#,
        );
        assert!(facts.controls.contains("select:run"), "{facts:?}");
    }

    #[test]
    fn structural_facts_ignore_commented_hidden_and_secret_shaped_controls() {
        let facts = structural_facts(
            r#"
// <input name="apiToken">
/* <select name="sk-live-secret"></select> */
const hidden = `<input type="hidden" name="apiToken">`;
const visible = `<select name="run"></select>`;
"#,
        );
        assert!(facts.controls.contains("select:run"), "{facts:?}");
        let rendered = format!("{facts:?}");
        for forbidden in ["apiToken", "apitoken", "sk-live-secret"] {
            assert!(
                !rendered.contains(forbidden),
                "{forbidden} leaked in {rendered}"
            );
        }
    }

    #[test]
    fn control_type_matching_uses_real_attribute_names_and_spacing() {
        let facts = structural_facts(
            r#"
const markup = `<input data-type="hidden" name="run"><input type = "hidden" name="hiddenrun">`;
"#,
        );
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
        let facts = structural_facts(
            r#"
const markup = `<select name="first" onchange="a()"></select><select name = "second" onchange="b()"></select>`;
"#,
        );
        assert!(facts.events.contains("change:first"), "{facts:?}");
        assert!(facts.events.contains("change:second"), "{facts:?}");
    }

    #[test]
    fn visible_text_inside_conditional_markup_is_extracted() {
        let facts = structural_facts(
            r#"const view = <div>{ready && <span>Original runtime reference</span>}</div>;"#,
        );
        assert!(facts.visible_tokens.contains("original"), "{facts:?}");
        assert!(facts.visible_tokens.contains("runtime"), "{facts:?}");
    }

    #[test]
    fn visible_text_after_jsx_expressions_is_extracted() {
        let facts = structural_facts(r#"const button = <button>{icon}Save</button>;"#);
        assert!(facts.visible_tokens.contains("save"), "{facts:?}");
    }

    #[test]
    fn type_only_imports_are_gaps_and_a_later_value_import_keeps_its_edge() {
        let root = std::env::temp_dir().join(format!(
            "pt-scan-type-only-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("types.ts"), "export type Label = string;\n").unwrap();
        std::fs::write(root.join("forward.ts"), "export type Forwarded = string;\n").unwrap();
        std::fs::write(root.join("only.ts"), "export type Only = string;\n").unwrap();
        std::fs::write(root.join("shown.ts"), "export const shown = 1;\n").unwrap();
        std::fs::write(root.join("runtime.ts"), "export const runtime = 1;\n").unwrap();
        std::fs::write(
            root.join("app.ts"),
            "import type { Label } from './types';\nexport type { Label as Forwarded } from './forward';\nimport { type Only } from './only';\nimport { type Hidden, shown } from './shown';\nimport type { ReactNode } from 'react';\nimport type { Missing } from './missing';\nimport type { Raw } from './helper?raw';\nimport { runtime } from './runtime';\nexport const app = runtime + shown;\n",
        )
        .unwrap();
        let bundle = scan(&root, "scan").expect("type-only fixture scans");
        std::fs::remove_dir_all(&root).ok();
        let edges = bundle["versions"][0]["edges"].as_array().unwrap();
        let pairs: Vec<_> = edges
            .iter()
            .map(|edge| {
                (
                    edge["from"].as_str().unwrap(),
                    edge["to"].as_str().unwrap(),
                    edge["type"].as_str().unwrap(),
                    edge["inferred"].as_bool().unwrap(),
                    edge.get("confirmation").is_some(),
                )
            })
            .collect();
        assert!(
            pairs.contains(&("module:app.ts", "module:runtime.ts", "dependsOn", true, false)),
            "{pairs:?}"
        );
        assert!(
            pairs.contains(&("module:app.ts", "module:shown.ts", "dependsOn", true, false)),
            "{pairs:?}"
        );
        for forbidden in [
            "module:types.ts",
            "module:forward.ts",
            "module:only.ts",
            "module:missing.ts",
        ] {
            assert!(
                !pairs.iter().any(|(_, to, _, _, _)| *to == forbidden),
                "{forbidden} became a dependsOn edge in {pairs:?}"
            );
        }
        let app = bundle["versions"][0]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["id"] == "module:app.ts")
            .unwrap();
        assert_eq!(
            app["pluginData"]["scan.unresolved"],
            "./types=type-only,./forward=type-only,./only=type-only,./missing=type-only,./helper?raw=unresolved"
        );
        let unresolved = app["pluginData"]["scan.unresolved"].as_str().unwrap();
        assert!(!unresolved.contains("react"), "{unresolved}");
        assert!(!unresolved.contains("./runtime"), "{unresolved}");
        assert!(!unresolved.contains("./shown"), "{unresolved}");
    }

    #[test]
    fn jsx_string_expressions_become_visible_text_and_call_arguments_do_not() {
        let root = std::env::temp_dir().join(format!(
            "pt-scan-jsx-literal-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let source = r#"export function SaveButton() {
  log("Archive");
  return (
    <>
      <button>{"Save"}</button>
      <span>{`Keep draft`}</span>
      <em>{`Queued ${name}`}</em>
      <i>{log("Publish")}</i>
    </>
  );
}
"#;
        std::fs::write(root.join("SaveButton.tsx"), source).unwrap();
        let result = scan(&root, "scan");
        std::fs::remove_dir_all(&root).ok();
        let bundle = result.expect("synthetic jsx literal scans");
        let node = bundle["versions"][0]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["id"] == "module:SaveButton.tsx")
            .unwrap();
        let visible = node["pluginData"]["scan.visibletext"].as_str().unwrap_or("");
        let tokens: Vec<&str> = visible.split(',').collect();
        for word in ["save", "keep", "draft"] {
            assert!(tokens.contains(&word), "{word} missing from {visible}");
        }
        for word in ["archive", "queued", "publish", "log"] {
            assert!(!tokens.contains(&word), "{word} leaked into {visible}");
        }
    }

    #[test]
    fn structural_fact_values_remain_bounded_single_lines() {
        let text = format!(
            "<label>{}</label><select name=\"run\"></select>",
            "visible ".repeat(300)
        );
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

    #[test]
    fn source_symbol_presence_distinguishes_declarations_and_comments() {
        let text = r#"
export function route() { return true; }
const helper = () => route();
// function commentedOut() {}
export class Widget {}
type WidgetProps = { ready: boolean };
interface WidgetState { ready: boolean }
declare function declaredOnly(): void;
"#;
        for symbol in [
            "route",
            "helper",
            "Widget",
            "WidgetProps",
            "WidgetState",
            "declaredOnly",
        ] {
            assert!(
                source_declares_symbol(text, "src/gateway.ts", symbol),
                "{symbol}"
            );
        }
        assert!(!source_declares_symbol(
            text,
            "src/gateway.ts",
            "commentedOut"
        ));
        assert!(!source_declares_symbol(text, "src/gateway.ts", "missing"));
        assert!(!source_declares_symbol(
            "export const unrelated = true;",
            "src/gateway.ts",
            "gateway"
        ));
        assert!(!source_declares_symbol(
            "export function broken( {",
            "src/broken.ts",
            "broken"
        ));
    }

    #[test]
    fn explicit_javascript_language_supports_extensionless_scripts() {
        assert_eq!(
            lookup_source_symbol(
                "function route() { return true; }",
                "scripts/gateway",
                "route",
                Some("javascript")
            ),
            SourceSymbolLookup::Found
        );
    }

    #[test]
    fn tsx_extension_selects_tsx_grammar_despite_typescript_label() {
        let text = "export function Widget() { return <button>Ready</button>; }";
        assert_eq!(
            lookup_source_symbol(text, "src/Widget.tsx", "Widget", Some("typescript")),
            SourceSymbolLookup::Found
        );
    }

    #[test]
    fn explicit_jsx_language_selects_tsx_grammar_for_custom_suffixes() {
        let text = "export function Widget() { return <button>Ready</button>; }";
        assert_eq!(
            lookup_source_symbol(text, "src/Widget.view", "Widget", Some("jsx")),
            SourceSymbolLookup::Found
        );
    }

    #[test]
    fn typescript_extension_uses_typescript_grammar_despite_javascript_label() {
        let text = "declare const input: unknown;\nconst value = <string>input;\nexport function route() { return value; }";
        assert_eq!(
            lookup_source_symbol(text, "src/gateway.ts", "route", Some("javascript")),
            SourceSymbolLookup::Found
        );
    }

    #[test]
    fn explicit_jsx_language_overrides_typescript_extension() {
        let text = "export function Widget() { return <button>Ready</button>; }";
        assert_eq!(
            lookup_source_symbol(text, "src/Widget.ts", "Widget", Some("jsx")),
            SourceSymbolLookup::Found
        );
    }
}
