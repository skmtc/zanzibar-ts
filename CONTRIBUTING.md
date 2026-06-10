# Contributing

Thanks for considering a contribution. This page is the human-oriented distillation of
[`AGENTS.md`](AGENTS.md) (which is the authoritative, more detailed version — agents and humans
follow the same rules here).

## The most valuable contribution: a correctness report

This is an authorization engine, so a **bug report showing a wrong decision beats any feature PR**
— especially an over-grant (`allow` where the model says `deny`). The ideal shape is a minimal
differential: the model (JSON or `defineModel` code), the tuples, the query, what OpenFGA/SpiceDB
says, and what `@zanzibar-ts/core` says. That is exactly the form the test suite consumes, and it
enters the permanent corpus with the fix.

**A suspected security issue (over-grant, non-termination, tenant leak) goes through
[private reporting](SECURITY.md) — not a public issue.**

## Setup & the gate

```sh
pnpm install
pnpm verify          # the everyday gate: format · lint · types · all tests · every doc example
```

`pnpm verify` must be green before every commit. The fuller lanes:

```sh
pnpm run ci                                  # verify + shuffle + boundary check + publish dry-run + coverage
pnpm oracles:up && pnpm test:differential    # the live five-way vs real OpenFGA + SpiceDB (Docker)
```

## Things that will get a PR bounced

- **Breaking the honest-oracle boundary.** Nothing under `packages/conformance/` may import
  `@zanzibar-ts/core` — the oracles are independent _on purpose_ (this is the heart of
  [TRUST.md](TRUST.md)). A CI grep enforces it.
- **Weakening a fence or a test to make something pass.** On a common-core disagreement, OpenFGA is
  canonical — the engine moves, not the oracle.
- **`any`, or `as` casts in production code** (tests may use `as`). Narrow via guards/runtime
  checks; dispatch unions with `ts-pattern` (`match(...).exhaustive()`), not `if`/`switch` chains.
- **Doc examples that don't run.** Every ` ```ts ` block in README/guides is executed by
  `pnpm test:doc`; a snippet that can't run must be fenced ` ```ts ignore ` and backed by a real
  test elsewhere.
- **Hand-written API tables.** Reference docs derive from JSDoc on the curated `mod.ts` surface.

## What CI runs (GitHub Actions)

Everything above runs in Actions — there is no "works only on the maintainer's machine" lane:

| When                                    | Workflow / job           | What                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| every push & PR                         | `ci` / fast lane         | `pnpm verify` + shuffle + boundary check + build + `publish:dry` + coverage floors (no Docker)                                                                                                       |
| every push & PR                         | `ci` / links             | offline link + anchor check over all repo markdown                                                                                                                                                   |
| every push & PR                         | `ci` / worker            | the bundled Worker in real workerd + real D1 (`@cloudflare/vitest-pool-workers` smoke)                                                                                                               |
| every push & PR                         | `security` / deps + sast | OSV.dev supply-chain scan · Semgrep project-invariant rules                                                                                                                                          |
| nightly + on-demand                     | `ci` / heavy lane        | the live **five-way differential** (reference · OpenFGA · ours · SpiceDB · Datalog) in Docker, across an OpenFGA version matrix, plus the generated fuzz loop and the wider bounded-exhaustive sweep |
| weekly + on-demand                      | `security` / fuzz        | coverage-guided fuzzing (Jazzer.js/libFuzzer)                                                                                                                                                        |
| weekly + every push                     | `codeql`                 | CodeQL `security-and-quality` (skipped while the repo is private — code scanning needs GHAS; resumes automatically when public)                                                                      |
| version bump on main (auto) + on-demand | `release`                | probe for unpublished versions → the full gate **plus** the live five-way, then npm **trusted publishing** (OIDC, auto-provenance) of the missing versions in dependency order                       |

On-demand = the **Run workflow** button (`workflow_dispatch`), or `gh workflow run ci` /
`gh workflow run security`. The heavy lane is the same `pnpm oracles:up && pnpm test:differential`
you can run locally with Docker.

## Repo layout (short version)

`packages/core` is the engine (curated front door: `mod.ts`); `packages/conformance` is the oracle
harness (independent — see above); `packages/dsl` the OpenFGA-DSL bridge; `packages/model` shared
vocabulary; `apps/worker` the reference Cloudflare Worker; `docs/guide/` the user docs and
`docs/NN-*.md` the internal design notebook ([index](docs/README.md)).

## Releasing

Releases are **automatic, JSR-style: a version bump landing on `main` is the release decision.**
Every push to main runs a seconds-cheap probe comparing each package's version against the
registry; when one is missing, the `release` workflow runs the **full gate including the live
five-way differential on that commit**, then publishes the missing versions via npm **trusted
publishing** — OIDC, no stored tokens, provenance attestations binding each tarball to the public
commit + workflow run. Publishing is idempotent (already-published versions are skipped), so a
failed run is safely re-run; `gh workflow run release` remains as a manual override.

Publishing is **CI-only**, enforced twice: a `prepublishOnly` guard refuses any non-CI publish
before npm is even contacted (`--dry-run` stays allowed), and each package's npm **Publishing
access** is set to _"Require two-factor authentication and disallow tokens"_ — with the trusted
publisher configured, the workflow's OIDC publish is the only non-interactive path that works.

To cut a release: bump the version(s) in the affected `package.json`s (core also has the gated
`VERSION` constant), move the `[Unreleased]` CHANGELOG entries under the new version, commit, and
push.

One-time bootstrap (done 2026-06-10 for the `0.1.x` line, recorded for posterity): create the npm
org; first-publish each package **locally** (trusted publishers are configured on package
settings, which need the package to exist); configure the trusted publisher on each package
(GitHub Actions · `skmtc/zanzibar-ts` · `release.yml` · allowed action: publish). The repo must be
public — provenance requires the Sigstore public log.

## Commits & PRs

- Keep `pnpm verify` green at every commit; add tests _with_ the change (test-first is the house
  discipline — for engine semantics, extend the conformance corpus, not just unit tests).
- Update the docs in the same PR as the behaviour they describe.
- Plain, descriptive commit messages; a PR should say what changed and how it's proven.
