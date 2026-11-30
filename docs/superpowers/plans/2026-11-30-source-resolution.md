# Revision-aware source resolution implementation plan

1. Add failing Rust tests for default `notChecked`, root-relative resolution, stale revision, missing file, missing symbol, and out-of-root invalid references.
2. Implement scan-visible symbol detection and read-only source resolution helpers.
3. Extend `validate` argument parsing and envelope output; keep legacy output unchanged.
4. Extend CLI envelope integration tests and docs (`cli-contract`, `mapping-contract`, `rpd`).
5. Run Rust/web/clippy/build/envelope/parity/acceptance verification, then PR and review.
