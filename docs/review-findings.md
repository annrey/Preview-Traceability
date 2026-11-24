# Review Findings

Findings from a full-codebase review of the current `main` revision. Each entry names its location with a Rust signature or excerpt where the code is involved. Severity is advisory; nothing here is a functional defect.

## Verified baseline

```text
cargo test --locked      # 10 passed
npm --prefix web test    # 27 passed
npm --prefix web run build  # tsc --noEmit && vite build: clean
cargo clippy --locked --all-targets  # 3 style warnings only
```

The `validate`, `inspect`, `index`, and `impact` commands run correctly against every bundle in `examples/`. `review` and `serve` were verified on `demo.bundle.json` with `demo.finding.json` — the only checked-in finding, and it anchors to snapshot `v2` of the demo bundle; reproducing `review` for the other bundles needs a matching finding fixture.

## Findings

### 1. No continuous integration — advisory

The repository has a complete test suite but no CI workflow to run it. Regressions depend on a contributor running the commands locally.

### 2. No LICENSE file — advisory

The README documents dependency licenses (MIT) in detail, but the project itself does not declare one.

### 3. `main.ts` concentration — low

`web/src/main.ts` holds all five view renderers plus the finding editor, impact panel, and canvas dock in 655 densely formatted lines. The pure helpers already live in separate modules (`canvas.ts`, `capture.ts`, `finding.ts`, `graph.ts`, `impact.ts`, `project-index.ts`); the view layer is the remaining monolith. Splitting per view keeps diffs reviewable.

### 4. Mermaid node binding relies on internal IDs — low

```typescript
// web/src/main.ts — Mermaid flow mode
const m = el.id.match(/flowchart-n(\d+)-/);
if (m && targets[+m[1]]) { el.dataset.node = targets[+m[1]].id; ... }
```

This couples `data-node` to Mermaid's internal element naming: the declaration index is read out of the element's own ID (`flowchart-n<index>-...`), so SVG traversal order is not involved. If a Mermaid upgrade changes the ID format, the match returns `null` and the node stays unbound — no error is raised and the text fallback does not run, so diagram selection silently stops working. Asserting the binding in a test, or a fallback mapping by rendered label, would surface a break instead.

### 5. Impact contract couples magic numbers — low

```rust
// src/impact.rs
const MAX_HOPS: u8 = 3;
const MAX_ITEMS: usize = 50;
```

```typescript
// web/src/impact.ts
if (data?.schemaVersion!==1 || ... || data.maxHops!==3 || data.items.length>50 ...)
```

The client hardcodes `3` and `50` against `src/impact.rs`'s `MAX_HOPS`/`MAX_ITEMS`. Per-item `hops` are already validated against `data.maxHops`, so the literal `!==3` and `>50` checks are the only coupling — changing the Rust constants requires a matching frontend edit. A shared schema constant, or validating `maxHops` as a bounded positive integer rather than a literal, removes it.

### 6. Bundle read has no size cap — informational

```rust
// src/main.rs
fn read_bundle(path: &Path) -> io::Result<Vec<u8>> {
    let bytes = fs::read(path)?;   // unbounded
    validate(&bytes)?;
    Ok(bytes)
}
```

The whole bundle is read into memory, then held twice (`ServerState::bytes` and `Arc<Bundle>`). A multi-gigabyte JSON exhausts memory. Acceptable for a local tool; a documented cap would harden the `serve <path>` case.

### 7. Documentation drift — informational

- `README.md` names only `GET /api/bundle`; `GET /api/project-index` and `GET /api/impact` are documented in `docs/project-index.md` but absent from the README endpoint summary.
- `README.md` requires Node.js 22.12+, but `web/package.json` has no `"engines"` field, so npm does not warn on older versions.

### 8. Clippy style warnings — informational

Under Rust 1.99, three lints in `src/capture.rs`:

```rust
// clippy::manual_is_multiple_of
if input.len() < 44 || input.len() % 4 != 0 { ... }   // → !input.len().is_multiple_of(4)

// clippy::chunks_exact_to_as_chunks
for (encoded, decoded) in core[..32].chunks_exact(4).zip(header.chunks_exact_mut(3)) { ... }
// → core[..32].as_chunks::<4>().0 / header.as_chunks_mut::<3>().0
```

Cosmetic only; no action required.

## Confirmed non-issues

Checked during the review and verified safe: all `innerHTML` interpolation passes through `esc()`; Mermaid runs at `securityLevel: 'strict'`; the server binds loopback with GET-only routes; `png_dimensions` enforces canonical padded Base64 and validates IHDR against declared dimensions without decoding pixels; `source_label` strips control characters before display; review output omits `source`, `pluginData`, `codeLinks`, and any unknown fields by design.
