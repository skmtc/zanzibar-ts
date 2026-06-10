# Docs index

Two distinct trees live under `docs/`. **If you are here to use the library, you want
[`guide/`](guide/) — start at the repo-root [`README.md`](../README.md).**

## `guide/` — the user docs

How to use `@zanzibar-ts/core`, organized by job
([Diátaxis](https://diataxis.fr/)):

- **Tutorial** — the [README quickstart](../README.md) (install → model → write → check, end to end).
- **How-to recipes** — [`guide/recipes/`](guide/recipes/): GitHub-style roles, time-bound access,
  multi-tenant isolation, write-on-create, migrating an OpenFGA DSL model.
- **Concepts** — [`guide/concepts/`](guide/concepts/): ReBAC & tuples, the consistency model,
  caveats/ABAC, limits & gotchas.
- **Reference** — [`guide/reference/`](guide/reference/): the error contract. The API reference is
  the JSDoc on the curated `packages/core/mod.ts` surface (shown on hover in your editor).
- **Deploy** — [`guide/deploy/`](guide/deploy/): Cloudflare Workers + D1.

Every ` ```ts ` block in the guide is executed in CI (`pnpm test:doc`) — examples are
verified-correct, not illustrative.

## `NN-*.md` — the internal design notebook

The numbered files (`01-strategy.md` … `14-quickstart.md`) are the **builder's record**: design
rationale, decision history, and the testing/assurance strategy, written *while the engine was
built*. They are kept verbatim as history — status banners reflect the moment they were written, so
an early file may say "planning" about things that have long since shipped. They are **not** usage
docs and may reference internal phase numbers (`§9.3a` etc. — sections of the project's build
tracker).

Two of them are useful to outsiders:

- [`08-testing-strategy.md`](08-testing-strategy.md) — the full audit artifact behind
  [`TRUST.md`](../TRUST.md) (bug-class → technique grid, residual-risk register).
- [`02-feature-matrix.md`](02-feature-matrix.md) — the OpenFGA/SpiceDB feature-core comparison the
  engine was scoped against.
