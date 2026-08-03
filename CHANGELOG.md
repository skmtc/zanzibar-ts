# Changelog

All notable changes to the `@zanzibar-ts/*` packages. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org)
(pre-1.0: minor bumps may break).

## [Unreleased]

### Fixed

- **`@zanzibar-ts/core` — a declared condition is now a requirement, not an option.** A relation
  restricted to `[user with cond]` was satisfied by a tuple stored **without** any condition, which
  granted unconditionally and forever. The restriction match compared only the subject's type and
  ignored the condition the restriction named. It now orphans such a tuple exactly as a narrowed
  **type** restriction does — including a tuple carrying a condition the relation never declared, so
  a tuple can no longer choose which gate it is judged by.

  **Behavior change.** If a store holds unconditioned tuples on a relation that declares a
  condition, those tuples stop granting. That is the point of the fix — most sharply when a model
  evolves `[user]` → `[user with cond]`, where every prior grantee previously kept permanent
  unconditional access — but it is a change in decisions for existing data, so audit before
  upgrading.

  Unchanged: a relation that declares **no** condition still ignores a tuple's condition (the
  documented gotcha in the other direction).

## @zanzibar-ts/core 0.1.1 — 2026-06-10

### Changed

- npm-page refresh: the packaged README no longer shows the pre-release install banner (the
  `0.1.0` tarball shipped hours before publication status landed in the docs). No engine changes.
- First release cut by the automated pipeline (version-bump-on-main → full gate incl. the live
  five-way differential → trusted publishing).

## 0.1.x — 2026-06-10

The initial public release: `@zanzibar-ts/core@0.1.0` · `@zanzibar-ts/model@0.1.0` ·
`@zanzibar-ts/dsl@0.1.1` · `@zanzibar-ts/testkit@0.1.1`. Bootstrap-published from the maintainer's
machine after the full release gate — including the live five-way differential — ran green; these
first versions carry **no provenance attestations**. Subsequent releases ship via the `release`
workflow with trusted publishing + provenance.

### Added

- `@zanzibar-ts/core` 0.1.0 — the engine: `check` / `expand` / `listObjects` / `listUsers` /
  `explain`, typed `defineModel` builder, conditions over a bounded CEL subset, in-memory +
  Cloudflare D1 stores, consistency tokens, versioned model storage, multi-tenancy, and the
  exported store contract suites.
- `@zanzibar-ts/model` 0.1.0 — shared vocabulary (OpenFGA JSON model types, expand-tree, error
  categories).
- `@zanzibar-ts/dsl` 0.1.1 — OpenFGA DSL → model bridge.
- `@zanzibar-ts/testkit` 0.1.1 — function-style assertions over `node:assert/strict`. (0.1.0 was
  consumed by a phantom staged publish during the 2FA bootstrap and never released.)
- The verification program: five-way differential (OpenFGA · SpiceDB · Datalog · reference ·
  ours), property/metamorphic/bounded-exhaustive/stateful tests, fuzzing, mutation testing — see
  [TRUST.md](TRUST.md).
