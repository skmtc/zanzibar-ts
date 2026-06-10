# Can you trust `@zanzibar-ts/core`?

An authorization engine is the one library where a bug is a security incident, not a bug report. A
wrong `allow` is privilege escalation; a check that never terminates is a denial-of-service vector.
So the only honest answer to "can I rely on this?" is a description of **how it's proven** — and an
honest account of what remains unproven. This page is that account. It is deliberately not a
marketing page.

For the full internal audit artifact (every technique, every blind spot, the bug hypotheses), see
[`docs/08-testing-strategy.md`](docs/08-testing-strategy.md). This page is the summary a reviewer
reads first.

## How this was built (provenance)

**This library was written by an AI coding agent** (Anthropic's Claude), working under human
direction. The human set the goals, the architecture decisions, and the verification bar; the agent
wrote the engine, the tests, and these documents. There has been **no line-by-line human code
review**. You should weigh that fact directly — it is not hidden in a footnote precisely so that you
can decide whether it changes the risk for your use case.

The development methodology was chosen with that authorship in mind: **don't trust the author —
trust the checks.** Concretely:

- **The verification harness was built _before_ the engine** (test-first at the project level, not
  just the function level). The oracle infrastructure existed and was validated against real
  external engines before the first line of the evaluator.
- **The decisive oracles are not AI-written.** OpenFGA and SpiceDB are production authorization
  engines written by other teams, run live in CI. Agreement with them is the core correctness claim
  — an author (human or AI) cannot bias an oracle they didn't write.
- **The harness is mechanically firewalled from the engine.** Nothing under
  `packages/conformance/` may import the engine — enforced by a CI check
  (`scripts/check-boundary.ts`, catching both the package-specifier and relative-path import
  forms) that is itself proven to trip by a committed self-test
  (`packages/conformance/boundary-tripwire.test.ts` plants a violation in each form and asserts
  the check fails). The reference evaluator interprets OpenFGA JSON independently rather than
  reusing engine code, so a single shared mistake cannot silently satisfy both sides.
- **The suite is checked against sabotage.** Mutation testing plants deliberately-wrong engine
  variants and requires the corpus to catch every one — guarding against the classic AI failure
  mode of tests that mirror the implementation instead of constraining it.
- **Every claim in the docs executes.** Each code block in the README and guides runs in CI; prose
  cannot drift from behaviour unnoticed.

What this does **not** buy you is stated in [the honest limits](#the-honest-limits-residual-risk)
below — including the one risk that is specifically _worse_ under AI authorship.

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
| **ours**      | this engine (`@zanzibar-ts/core`)                  | the thing under test                                      |
| **reference** | a brute-force, trustworthy-by-inspection evaluator | written to be obviously correct, not fast                 |
| **OpenFGA**   | the canonical Zanzibar implementation, run live    | a real external engine (the spec we match)                |
| **SpiceDB**   | a second real external engine, run live            | a _different_ codebase and team                           |
| **Datalog**   | a bottom-up, stratified Datalog oracle             | a different _paradigm_ — catches shared top-down mistakes |

The Datalog oracle matters more than it looks: `ours` and `reference` share a top-down resolution
strategy, so a misunderstanding baked into both would be invisible to a differential _between_ them.
The bottom-up oracle resolves the same questions a completely different way — and it is exactly what
caught a real over-grant bug (an exclusion reading a value poisoned by a cut cycle; the fix and its
regression suite live in `packages/core/eval/check.ts` + `packages/core/eval/memo-cycle.test.ts` +
`packages/core/eval/exclusion-recursion.test.ts`). Live OpenFGA then confirmed the fix.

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
  found and fixed a stack-overflow DoS in the model builder (regression pinned in
  `packages/core/model/build.test.ts`; the original crash artifact is committed under `apps/fuzz/`).
- **Mutation testing** — deliberately broken engine variants must be _caught_ by the suite, proving
  the corpus actually discriminates a wrong engine from a right one.
- **From-spec truth tables** for the conditions (CEL) evaluator, plus a differential against an
  independent CEL engine and live OpenFGA's `cel-go` — a triple oracle for the ABAC layer. Worth
  stating plainly: the conditions evaluator is a **hand-rolled, AI-written lexer/parser/tree-walker**
  (`packages/core/eval/cel/`) — a bespoke language implementation, classically the highest-risk
  component class — which is exactly why it gets a triple oracle, a deliberately bounded grammar,
  and fail-closed type handling rather than ordinary unit tests. The independent CEL engine used as
  an oracle is a dev-only dependency, never shipped.
- **SAST + supply-chain** — Semgrep project-invariant rules (no `eval`, no unsafe casts; run them
  yourself: `pnpm sast`), an OSV.dev dependency scan (`pnpm audit:deps`), and CodeQL configured in
  CI (it executes once the repo is public — GitHub code scanning does not run on a private repo
  without Advanced Security, so today this leg is configured but dormant).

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
- **The release channel is a single human.** The project has one maintainer, who directs the AI
  author and controls the GitHub repo and (once published) the npm packages. There is no second
  reviewer on the publish path, no signing/provenance story yet, and no organization behind it.
  The release pipeline (`.github/workflows/release.yml`) is npm **trusted publishing with
  provenance attestations** from the public CI — OIDC, no stored tokens, each tarball traceable to
  a public commit and workflow run — and it re-runs the full gate _including the live five-way
  differential_ on the release commit before anything publishes. Honest caveat about what's live
  today: the **first** versions (`0.1.x`, 2026-06-10) were bootstrap-published from the
  maintainer's machine after that same gate ran green locally, because npm requires a package to
  exist before a trusted publisher can be configured — so they carry **no provenance
  attestations**. Provenance starts with the first pipeline release. If that matters for your
  risk profile, wait for it or build from a pinned commit and compare.
- **Correlated AI error.** The engine, the brute-force reference, the Datalog oracle, and the
  harness were all written by the same AI agent. A misunderstanding of the spec could in principle
  be baked into all of them consistently. The legs that are immune to this are the **live OpenFGA
  and SpiceDB differentials** (independent codebases, independent authors) — which is why they are
  the core argument and run across a version matrix. The corollary: in the **fenced classes**,
  where the SpiceDB leg is excluded by design, the only fully-independent check is live OpenFGA
  (where it admits the case) plus hand-derived from-spec truth tables. If your workload leans on
  fenced behaviour (cyclic schemas/data, wildcard × exclusion, model-evolution narrowing), your
  residual risk is higher than for the common core — that concentration is the honest cost of the
  authorship model.

## How to audit this yourself

- `pnpm verify` — the offline gate (format, lint, type-check, all
  unit/property/metamorphic tests, every documentation example).
- `pnpm run ci` — the full fast lane (adds shuffle, the honest-oracle boundary check, the
  packaging gate — publint + attw over freshly packed tarballs — and coverage gates).
- `pnpm oracles:up && pnpm test:differential` — the live five-way against real OpenFGA +
  SpiceDB (Docker).
- `pnpm sast` and `pnpm audit:deps` — the Semgrep invariant rules and the OSV.dev dependency scan,
  runnable locally.
- Read [`docs/08-testing-strategy.md`](docs/08-testing-strategy.md) §9 — a bug-class → technique
  grid built for a skeptical reviewer to walk. It is the _design-time_ audit artifact and parts of
  its inventory lag what has since shipped (the banner at its top says what); where it and this
  page disagree, this page plus the tests it cites are current.
