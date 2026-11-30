# Shared contract negative-case evidence design

## Outcome

Create one repeatable synthetic evidence harness for the negative distinctions required by V3, instead of leaving the proof scattered across unrelated test output. The harness prints a machine-readable JSON report and is backed by a committed report artifact. It covers:

1. confirmed support vs unresolved candidate support;
2. documentation/adjacent context vs actual support;
3. a missing check vs an identified check that was not run;
4. invalid source references vs unavailable source files;
5. wrong bundle digest vs absent legacy digest;
6. legacy schema compatibility vs unsupported schema versions.

The milestone changes evidence and CI wiring only. It does not change product behavior, mapping semantics, schema compatibility, source resolution, or the non-invasive trust boundary. All fixtures are synthetic.

## Allowed side effects

- add `tests/contract-negative-evidence.mjs`;
- add a CI step running that harness after the Rust build;
- add `docs/reviews/2026-11-30-contract-negative-evidence.json` captured from the harness;
- update RPD/docs references so the shared evidence set is discoverable;
- add focused test coverage only where the harness exposes a missing contract distinction.

## Evidence required

- the harness exits nonzero if any negative distinction collapses into success;
- candidate support, documentation-only context, missing checks, invalid source paths, missing source files, wrong digests, absent digests, and unsupported schemas each keep distinct outward states;
- offline validation remains valid but explicitly `notChecked` when no source root is supplied;
- existing Rust, web, CLI envelope, CLI/HTTP parity, candidate acceptance, clippy, and build checks remain green;
- the PR body pins the tested revision and distinguishes harness generation from independent test-suite verification.

## Negative case

A candidate or documentation edge must not be reported as confirmed support; a wrong digest must fail rather than resolve as `legacyUnverified`; an invalid path must not be conflated with a missing file; an unsupported schema must fail rather than report compatible-newer.

## Deliberately out of scope

- browser presentation changes;
- human fresh-reviewer timing;
- independent real-project proof;
- portable release packaging;
- execution, instrumentation, or modification of any target project;
- automatic confirmation of candidate mappings.
