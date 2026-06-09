# Can you trust `@zts/core`?

An authorization engine is the one library where a bug is a security incident, not a bug report. A
wrong `allow` is privilege escalation; a check that never terminates is a denial-of-service vector.
So the only honest answer to "can I rely on this?" is a description of **how it's proven** — and an
honest account of what remains unproven. This page is that account. It is deliberately not a
marketing page.

For the full internal audit artifact (every technique, every blind spot, the bug hypotheses), see
[`docs/08-testing-strategy.md`](docs/08-testing-strategy.md). This page is the summary a reviewer
reads first.

## The threat model: failures aren't symmetric

The test strategy is shaped by the fact that the failure modes are not equally bad:

- **A false `allow` is a breach** — unauthorized access. These get CVEs. The suite is weighted to
  catch **over-grants**.
- **A false `deny` is an availability bug** — annoying, visible, usually caught in normal use.
- **A wrong `listObjects` / `listUsers` set** is an information leak (too many) or a broken UI (too
  few).
- **Non-termination / unbounded resolution is a DoS** — a hostile model or tuple graph.

Every construct that can silently _widen_ access — exclusion (negation), wildcards, intersection,
cycles, and model evolution (tuples orphaned by a model change) — is treated as a high-value target.

## The core argument: a five-way differential

The engine is not graded against its own author's expectations. Every decision on the common feature
core (C1–C11) is cross-checked against **five independent deciders** that must all agree:

| Decider       | What it is                                         | Why it's independent                                      |
| ------------- | -------------------------------------------------- | --------------------------------------------------------- |
| **ours**      | this engine (`@zts/core`)                          | the thing under test                                      |
| **reference** | a brute-force, trustworthy-by-inspection evaluator | written to be obviously correct, not fast                 |
| **OpenFGA**   | the canonical Zanzibar implementation, run live    | a real external engine (the spec we match)                |
| **SpiceDB**   | a second real external engine, run live            | a _different_ codebase and team                           |
| **Datalog**   | a bottom-up, stratified Datalog oracle             | a different _paradigm_ — catches shared top-down mistakes |

The Datalog oracle matters more than it looks: `ours` and `reference` share a top-down resolution
strategy, so a misunderstanding baked into both would be invisible to a differential _between_ them.
The bottom-up oracle resolves the same questions a completely different way — and it is exactly what
caught a real over-grant bug (an exclusion reading a value poisoned by a cut cycle; see
[§9.3a in `docs/08`](docs/08-testing-strategy.md)). Live OpenFGA then confirmed the fix.

This runs two ways:

- **Offline, every commit** — an OpenFGA-baked golden replay plus an offline three-way agreement of
  `reference`, `ours`, and the Datalog oracle, with no Docker. This is the everyday gate.
- **Live, in CI's heavy lane** — the full five-way against real OpenFGA + SpiceDB containers, across
  an **OpenFGA version matrix**, including a generated fuzz loop.

## Beyond the differential

A differential only checks the inputs you feed it. These techniques attack the gaps:

- **Property-based testing** (fast-check, 1000+ seeds) — `ours == reference` over generated models
  and queries.
- **Metamorphic / oracle-free laws** — properties true regardless of any oracle: the definitional
  law that `listObjects` returns exactly the objects `check` would allow, monotonicity (adding a
  tuple never revokes access), permutation-invariance, and `expand`-set equals `check`.
- **Bounded-exhaustive checking** — over _every_ small model × tuple-set × query, a near-proof
  within a finite scope (a real bug, if small, has nowhere to hide there).
- **Stateful / model-based testing** — random write/delete/check histories, catching bugs that only
  appear across mutations.
- **Coverage-guided fuzzing** (Jazzer.js / libFuzzer) over `buildModel` and the evaluator — which
  found and fixed a stack-overflow DoS in the model builder ([§9.20a](docs/08-testing-strategy.md)).
- **Mutation testing** — deliberately broken engine variants must be _caught_ by the suite, proving
  the corpus actually discriminates a wrong engine from a right one.
- **From-spec truth tables** for the conditions (CEL) evaluator, plus a differential against an
  independent CEL engine and live OpenFGA's `cel-go` — a triple oracle for the ABAC layer.
- **SAST + supply-chain** — Semgrep project-invariant rules (no `eval`, no unsafe casts), an OSV.dev
  dependency scan, and CodeQL in CI.

## What this has actually caught

The program is not theoretical — it has found and fixed **real bugs** in the engine (and in the
reference, where they shared a flaw):

- An **over-grant** under exclusion-on-a-cycle (the Datalog oracle was the discriminator).
- Two **TTU / arrow** bugs, one of them an over-grant that followed a parent orphaned by model
  evolution.
- A **stack-overflow DoS** in `buildModel` on a deeply-nested model (found by fuzzing).

A trust story with no scars is a trust story that hasn't been tested.

## The honest limits (residual risk)

Assurance includes stating what remains unproven:

- **Bounded scopes are not proofs of the unbounded.** Exhaustive/bounded methods certify a finite
  scope; a bug that only manifests at larger scale can survive. Mitigated by overlapping bounds, not
  a universal proof.
- **"Correct" means "matches OpenFGA"** on the common core — a living implementation, not a frozen
  standard. It can change between versions (hence the matrix) and has its own bugs.
- **The fenced classes rest on judgement.** A few intentionally-divergent corners (cyclic schemas,
  cyclic membership data, wildcard × exclusion, model-evolution narrowing) are excluded from the
  SpiceDB leg and validated by the offline three-way + hand-derived from-spec truth tables — i.e.
  partly by engines we wrote. This is the top item on the assurance roadmap for exactly that reason.
- **Test infrastructure is code too.** The runner, comparator, generators, and oracles can harbour
  bugs; mutation testing and judge-equivalence laws bound this but do not eliminate it.

## How to audit this yourself

- `deno task verify` — the offline gate (format, lint, type-check, doc-lint, all
  unit/property/metamorphic tests, every documentation example).
- `deno task ci` — the full fast lane (adds shuffle, the honest-oracle boundary check,
  `publish --dry-run`, and coverage gates).
- `deno task oracles:up && deno task test:differential` — the live five-way against real OpenFGA +
  SpiceDB (Docker).
- Read [`docs/08-testing-strategy.md`](docs/08-testing-strategy.md) §9 — a bug-class → technique
  grid built for a skeptical reviewer to walk.
