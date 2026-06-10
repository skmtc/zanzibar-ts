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

## Repo layout (short version)

`packages/core` is the engine (curated front door: `mod.ts`); `packages/conformance` is the oracle
harness (independent — see above); `packages/dsl` the OpenFGA-DSL bridge; `packages/model` shared
vocabulary; `apps/worker` the reference Cloudflare Worker; `docs/guide/` the user docs and
`docs/NN-*.md` the internal design notebook ([index](docs/README.md)).

## Commits & PRs

- Keep `pnpm verify` green at every commit; add tests _with_ the change (test-first is the house
  discipline — for engine semantics, extend the conformance corpus, not just unit tests).
- Update the docs in the same PR as the behaviour they describe.
- Plain, descriptive commit messages; a PR should say what changed and how it's proven.
