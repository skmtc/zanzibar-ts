---
name: zts-engine
description: >-
  Method (not reference) for WORKING ON the @zanzibar-ts/core authorization engine in this repo. Use when editing
  `packages/core/` or `packages/conformance/`, diagnosing a wrong or surprising `check`/`listObjects`/`listUsers` result, chasing
  a differential mismatch ("ours != openfga/reference/datalog"), adding an engine capability (a store, a
  consistency/model/tenancy layer, a new query, conditions), running the oracle differential, or deciding
  whether a divergence is a bug or a fenced class. Encodes the verify-first stance, the five-way-differential
  debugging procedure, the additive-change discipline, and the cycle-soundness lockstep. NOT for writing
  user-facing docs (→ the `zts-docs` skill) and NOT for ordinary library usage (→ README + docs/guide). Defers
  to `AGENTS.md` for the invariant list and the gate commands rather than repeating them.
---

# zts-engine — a method for working on the @zanzibar-ts/core engine

The engine is **correctness-saturated**: proven across the C1–C11 common core by a five-way differential
(`reference == openfga == ours == spicedb == datalog`) plus property/exhaustive/stateful/fuzz/mutation testing.
The practical consequence for you: a result that looks "wrong" is **far more often your misunderstanding than a
real bug** — and when it IS a bug, it's high-value (an over-grant is a CVE). So **reproduce and verify before
you theorize, and never "fix" the evaluator to match a hunch.** Read `AGENTS.md` first for the invariants and
the gate; this skill is the *procedure*.

## Diagnosing a wrong or surprising decision

1. **Reproduce minimally and look at the resolution path.** Run the exact `check` with `engine.explain(req)`
   (or `createEngine({ tracer: new CollectingTracer() })`) and read `formatExplanation(...)` — every sub-check,
   its `depth`, and whether it `resolve`d / hit the `memo` / was fenced by a `cycle`. Most "bugs" resolve here
   (a missing tuple, an unconditioned relation ignoring a baked condition, a wildcard/userset subject-form
   mismatch, a model that orphaned a tuple at read time).
2. **Walk the oracle hierarchy — it is ordered by trust, not convenience:**
   - **reference** (`packages/conformance/reference/`) — brute-force, trustworthy-by-inspection. If `ours != reference`,
     ours is probably wrong.
   - **datalog** (`packages/conformance/oracle-datalog/`) — bottom-up, stratified, a *different paradigm*. It is the
     discriminator for a misunderstanding **shared** by ours AND reference (they share the top-down strategy).
     The §9.3a exclusion-under-cycle over-grant was invisible to `ours == reference` and caught only here.
   - **live OpenFGA** — **canonical** on the common core. On a genuine common-core dispute, match OpenFGA.
   - **SpiceDB** — a second real engine, but **excluded from the fenced classes** (below).
3. **If you change cycle handling, keep the two evaluators in lockstep.** `packages/core/eval/check.ts` and the
   reference's `packages/conformance/.../evaluate.ts` must agree on cycle soundness: memoize a result only when it did
   not depend on a still-open cycle (`lowlink >= depth`). A change to one without the other will pass
   `ours == reference` by accident or diverge live — both are traps.

## Adding an engine capability (the additive discipline)

Phases 10–16 (D1 storage, consistency/zookies, versioned models, multi-tenancy, ListUsers, caveats, the typed
builder) were all added with the **evaluator UNCHANGED**. Follow the same shape:

- **Add behind a seam, not in the evaluator.** New persistence/consistency/tenancy rides the async `TupleStore`
  / `SessionStore` / `ModelStore` interfaces or an optional wrapper (`RequestCache`, `OverlayStore`). New
  query semantics reuse `resolveCheck` (listObjects/listUsers are definitional over check).
- **Keep the baseline path byte-identical.** Gate the new work behind a per-feature flag so the
  unconditioned/old path is unchanged in behavior AND cost (the conditions work used a per-relation
  `mayBeConditioned` flag so unconditioned checks do zero extra store reads). Existing `: Engine` callers must
  be untouched.
- **Prove equivalence with a differential, don't just unit-test it.** `D1Store ≡ MemoryStore` over generated
  histories; `defineModel(builder) ≡ buildModel(JSON)` IR-equality; a new store passes the existing contract
  suite **verbatim**. The contract/differential/session suites should pass UNTOUCHED — if you had to weaken
  them, you changed semantics.
- **Wire the public surface:** a new cross-package module needs an `exports` entry in its `package.json`
  (no barrels; `packages/core/mod.ts` is the one sanctioned front door). JSDoc every public symbol (the `doc:lint`
  gate) and add a runnable `@example` that runs under `test:doc`.

## Running & reading the differential

- **Offline, every commit:** `pnpm verify` (golden replay + the offline three-way `reference == ours ==
  datalog`). No Docker.
- **Live, when you touched `eval/`, a store, or the IR:** `pnpm oracles:up` (OpenFGA + SpiceDB, waits
  healthy) → `pnpm test:differential` → `pnpm oracles:down`. Docker works in this environment — run
  it freely.
- **Live-only acceptance filters (a known foot-gun):** OpenFGA *rejects* writes the offline engines accept (and
  agree on) — **implicit self-tuples** (`group:g0#member@group:g0#member`) and **type-invalid writes**. Those
  are filtered for the live leg only; if a generated case fails live but not offline, check this first.
- A feature that touches semantics usually needs: a contract test, a differential leg, a property test, and —
  if it changes the IR — the importer/runner and the datalog program too.
- **Goldens are OpenFGA's baked answers, not ours.** Re-bake them (`packages/conformance/golden/bake-*.ts`, oracle up)
  only when the **corpus or the OpenFGA version** changes — a golden diff after an *ours-only* change is a
  **real bug signal, not a stale artifact**, so don't re-bake to make it green. The trace golden is the
  exception: it's baked from ours (`pnpm bake:trace`), so re-bake it after an *intentional* trace change.

## Bug or fenced class? (when NOT to match OpenFGA)

Some divergences are **by design** (`docs/02-feature-matrix.md` §5): cyclic schemas, cyclic membership data,
wildcard × exclusion, and model-evolution narrowing. These are **excluded from the SpiceDB leg** and validated
by **hand-derived from-spec truth tables** (`packages/core/eval/from-spec-oracle.test.ts`, and `packages/core/eval/cel/cel.test.ts`
for the CEL subset) + the offline three-way. Do **not** change ours to match SpiceDB
in a fenced class, and do **not** treat a SpiceDB disagreement there as a bug. A genuine over-grant in a fenced
class is still a real bug — validate it against the hand-derived spec, not against an engine.

## Engine-work gotchas (distinct from usage gotchas)

- **No `as` in production code** — narrow via guards / runtime checks (`as` is for tests only). **No `any`.**
- **Dispatch with `ts-pattern`** `match().with().exhaustive()` — not `switch`/`if`-chains. An exhaustive match
  over a closed union (e.g. `ErrorCategory`, a rewrite node) is the house style and catches a missed case at
  compile time.
- **Honest-oracle boundary:** nothing under `packages/conformance/` may import `@zanzibar-ts/core` (`pnpm check:boundary`
  greps for it). The only `core → conformance` bridge is the ours-driver, in tests.
- **Keep the core bundle small** (~29KB ships to the edge). Heavy deps (the OpenFGA syntax-transformer, cel-js)
  are dev/test-only or live in the separate `@zanzibar-ts/dsl` package — never import them from `packages/core/`.

## Before you commit

1. `pnpm verify` green (the everyday gate).
2. If you touched `eval/`, a store, or the IR: run the **live** differential (`oracles:up` + `test:differential`).
3. `pnpm run ci` before a release-ish checkpoint (adds shuffle, the boundary check, `publish:dry`, coverage).
4. Commit per `AGENTS.md` (no `Co-Authored-By`; gate green; don't push unless asked). Update `../RESUME.md` /
   `../CHECKLIST.md` (outside the repo) with what changed and what's next.

## Pointers

- `AGENTS.md` — the invariants, the gate, the house rules, the layout (the reference this skill defers to).
- `docs/08-testing-strategy.md` — the assurance arsenal + the bug-class → technique grid (§9); read it before a
  hardening pass.
- `../RESUME.md` — current phase state, the next-step options, and the rationale behind the invariants.
- `zts-docs` skill — for writing the USER docs; `docs/NN-*.md` is the internal design notebook.
