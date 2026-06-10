# Changelog

All notable changes to the `@zanzibar-ts/*` packages. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org)
(pre-1.0: minor bumps may break).

## [Unreleased]

### Added

- Initial public release line: `@zanzibar-ts/core` 0.1.0 (engine: `check` / `expand` /
  `listObjects` / `listUsers` / `explain`, typed `defineModel` builder, conditions over a bounded
  CEL subset, in-memory + Cloudflare D1 stores, consistency tokens, versioned model storage,
  multi-tenancy), `@zanzibar-ts/model` 0.1.0 (shared vocabulary), `@zanzibar-ts/dsl` 0.1.1
  (OpenFGA DSL bridge), `@zanzibar-ts/testkit` 0.1.0 (@std/assert-style assertions over
  node:assert/strict).
- The verification program: five-way differential (OpenFGA · SpiceDB · Datalog · reference ·
  ours), property/metamorphic/bounded-exhaustive/stateful tests, fuzzing, mutation testing — see
  [TRUST.md](TRUST.md).
