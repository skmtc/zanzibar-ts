# Zanzibar-TS — Testing, Verification & Assurance Strategy

> **Status update (2026-06-10, post-§17 replatform):** this document was written during Phases 8–9
> and parts of its inventory now LAG the shipped suite. Items its grids still mark "proposed ◻"
> that have SINCE SHIPPED: the OSV.dev supply-chain scan + Semgrep SAST (`security.yml`), the
> shuffled-order gate (`pnpm test:shuffle`), the real-workerd Worker smoke (the `worker` CI job),
> the buildModel DoS fuzz regression (`packages/core/model/build.test.ts` + `apps/fuzz/`), and the
> listObjects-completeness law. The toolchain is now **Node/pnpm** — read any `deno task X` as
> `pnpm X`. Where this document and [`TRUST.md`](../TRUST.md) disagree, TRUST.md (and the tests it
> cites) is current; this file is kept as the design-time audit record. Internal `§N.n` numbers
> reference the project's out-of-repo build tracker, not sections of this file.

Status: **living document.** v1 is feature-complete and Phase 8 (correctness deepening) is done.
This document exists to answer one question for a skeptical third party:

> *"Have you left any stone unturned in looking for ways this authorization engine could be wrong?"*

It is written as an **audit artifact**, not a wish-list. It (1) inventories what we already do, (2) is
honest about what that arsenal **structurally cannot see**, (3) catalogues every additional technique and
third-party tool we could apply, mapped to the specific blind spot each one attacks, and (4) ends with a
**residual-risk register** — the things that remain unprovable even after all of it. If code and this doc
disagree, one of them is wrong on purpose — say which.

Companion reading: `01-strategy.md` (why the differential approach), `02-feature-matrix.md` (the C1–C11
construct space + the §5 fence list), and `CHECKLIST.md §8` (the line-by-line state of the suite).

---

## 1. The correctness threat model (why testing here is asymmetric)

An authorization engine is not a normal library. Its failure modes are not symmetric, and the testing
strategy must reflect that:

- **A false `allow` is a security breach.** A check that returns `true` when it should return `false` is
  privilege escalation / unauthorized access. These are the bugs that get CVEs.
- **A false `deny` is an availability bug.** Annoying, visible, usually caught in normal use.
- **A wrong `listObjects`/`expand` set** is either an information-disclosure leak (too many objects) or a
  broken UI (too few).
- **A crash / unbounded resolution** is a denial-of-service vector (a hostile model or tuple graph that
  makes a check never terminate or blow memory).

**Implication for the suite:** we weight toward catching *over-grants* and *non-termination*, and we treat
every construct that can flip a result — `exclusion` (negation), `wildcard` (broad grant), `intersection`,
cycles, and **model evolution** (orphaned tuples, see §8.8) — as a high-value target, because a bug in any
of them silently widens access.

This framing is the lens for the rest of the document: a technique earns its place by how much
*over-grant / non-termination* risk it retires, especially in the classes our external oracles can't see.

---

## 2. What we already do (the defensive inventory)

The engine is built **test-first**: a trustworthy multi-oracle harness existed before the engine, and the
engine grew toward a suite that already passed. The techniques in play today:

| # | Technique | What it catches | Where it lives | Status |
|---|-----------|-----------------|----------------|--------|
| 1 | **N-version / differential** (five-way: reference · OpenFGA · ours · SpiceDB · datalog) | Any divergence in check/listObjects on the common core; grounds ours against two *real external* engines | `core/driver/differential.test.ts`, `conformance/run/runner.ts` | ✅ |
| 2 | **Brute-force reference oracle** | Independent, trustworthy-by-inspection ground truth | `conformance/reference/` | ✅ |
| 3 | **Paradigm-independent oracle** (bottom-up stratified Datalog) | *Shared* misunderstandings both top-down resolvers might inherit | `conformance/oracle-datalog/` | ✅ |
| 4 | **Golden / baked-expectation replay** | Regression against answers a live OpenFGA actually produced (offline, every commit) | `conformance/golden/` | ✅ |
| 5 | **Property-based testing** (fast-check, 1000+ seeds) | `ours == reference` over generated C1–C8 / TTU / rich scenarios | `core/eval/property*.test.ts` | ✅ |
| 6 | **Metamorphic / oracle-free properties** | Algebraic laws independent of any oracle: definitional (`listObjects ≡ {o:check(o)}`), monotonicity, permutation-invariance, idempotence, expand≡check-set | `core/eval/metamorphic.test.ts` (§8.1) | ✅ |
| 7 | **Bounded-exhaustive / small-scope** | A near-*proof* over every small model × tuple-set × query | `core/eval/exhaustive.test.ts` (§8.3) | ✅ |
| 8 | **Stateful / model-based** (fast-check commands) | Bugs that only appear over write/delete/check/listObjects *histories* | `core/store/history.test.ts` (§8.5) | ✅ |
| 9 | **Mutation testing** (G2; 10 mutants, reference mutated too) | Proves the corpus *discriminates* — that a wrong engine would be caught | `core/gates/mutation.test.ts` (§8.6) | ✅ |
| 10 | **Generated fuzz against live oracles** | Machine-generated models through the full five-way (not just ours-vs-reference) | `core/driver/fuzz-differential.test.ts` (§8.2) | ✅ |
| 11 | **Edge / boundary hardening** | Unicode & long ids, empty models, 5000-fan-out, concurrent==sequential | `core/eval/edge-hardening.test.ts` (§8.7) | ✅ |
| 12 | **Model-evolution / read-time type restrictions** | Tuples orphaned by a model change are ignored ("prior type restrictions ignored") | `core/eval/model-evolution.test.ts` (§8.8) | ✅ |
| 13 | **CPU-budget / step-count gate** (G6) | Memoization keeps an exponential-shaped DAG linear; depth cap holds | `core/perf.test.ts` | ✅ |
| 14 | **Coverage gates** | G1 (C1–C11 construct cells), G3 (core branch ≥90%), conformance self-coverage (≥82%) | `conformance/gates/`, `scripts/check-*coverage.ts` | ✅ |
| 15 | **Version matrix** | Drift across OpenFGA v1.16.1 / v1.17.0 / v1.17.1 | `.github/workflows/ci.yml`, `docker-compose.yml` | ✅ |
| 16 | **Architecture / boundary enforcement** | The honest-oracle boundary (no `conformance → @zanzibar-ts/core`) | `scripts/check-boundary.ts` | ✅ |
| 17 | **Static checks** | `deno check` (+ `no-any` / `no-as` house rules), `deno lint`, `deno fmt`, `publish --dry-run` | `deno task verify` / `ci` | ✅ |
| 18 | **Benchmark baseline** | Latency regressions | `core/bench/eval.bench.ts` | ✅ |
| 19 | **Regression / G4 loop** (freeze every real divergence as a golden + mutant) | Permanent immunity to any bug ever found | process (no divergence found yet) | ✅ (latent) |

This is already a strong, multi-paradigm suite. The rest of this document is about the bugs that can
*survive* it.

---

## 3. Structural blind spots (what the current suite cannot see)

A test suite has a *reach*. These are the regions outside this suite's reach — stated plainly so a reviewer
can judge the residual risk, and so §4/§5 have a target.

**B1 — The fenced classes have no external oracle.** Cycles, model-evolution, and wildcard×exclusion are
fenced *out* of the OpenFGA and SpiceDB legs (matrix §5). For exactly the subtlest semantics, the only
judges left are three engines **we authored from the same reading of OpenFGA**. The Datalog oracle breaks
*control-flow* independence (bottom-up vs top-down) but not *semantic-understanding* independence — and for
cycles it abstains entirely (it throws on negation cycles where ours/reference fence-to-`false`). A shared
misunderstanding of cycle or exclusion semantics would pass everything green. **This is the single largest
risk in the design.**

**B2 — `listObjects` shares one candidate-derivation heuristic across all three offline oracles.** ours,
reference, and datalog all derive the candidate object set the same way ("objects that appear in some
tuple"). The definitional metamorphic law (`listObjects ≡ {o:check(o)}`) only checks consistency *against
that same candidate set* — it cannot catch an object that *should* be enumerable but is never generated as
a candidate. A blind spot replicated in all three oracles is invisible to a differential among them.

**B3 — Concurrency is tested read-only.** "concurrent checks == sequential" exercises parallel *reads* over
an immutable store. Nothing exercises interleaved **write/check** execution across `await` points — exactly
where the per-query-memo isolation claim, and the engine's correctness under load, will be stressed once D1
makes the store genuinely async and concurrent.

**B4 — Model *acceptance* is untested as a correctness axis.** §8.2 proved ours accepts models OpenFGA
rejects (its conservative "potential loop" check); the fix was to *skip* them, not to assert parity.
"Does ours accept ⟺ OpenFGA accepts" is an entire correctness dimension with zero coverage.

**B5 — The generators cannot reach most of the model space.** `arbScenario` varies a narrow single-object
shape; `arbRich`/`arbTtu` vary *tuples over a fixed model*. No generator produces arbitrary valid OpenFGA
*type graphs* (multiple types, arbitrary relation nesting, deep arrow chains). Random and exhaustive testing
are only as good as the grammar they sample.

**B6 — "Right answer, wrong path."** Every assertion is on the final boolean/set. A change that corrupts the
resolution path, memo behaviour, or step count while preserving the corpus answers passes silently (the perf
gate bounds *steps* but does not pin the *shape* of resolution).

**B7 — The artifact under test is not the deployed artifact.** Tests run the TypeScript source under Deno.
The product is a ~20KB **bundle** running on **Cloudflare Workers (workerd)**. Bundling and the Workers
runtime (different globals, no Node APIs, V8 isolate limits) are an untested translation step.

**B8 — Spec completeness is assumed, not measured.** The corpus is OpenFGA's `consolidated_1_1_tests.yaml`.
Other OpenFGA suites exist (e.g. `abac_tests.yaml`), and the live spec has behaviours no test exercises. We
have no measure of corpus completeness relative to OpenFGA's actual semantics.

**B9 — Supply chain & dependencies.** `@openfga/syntax-transformer`, `@openfga/sdk`, `ts-pattern`,
`fast-check`, `@std/*` are trusted transitively. No automated vuln/audit scan runs.

---

## 4. The technique catalogue (everything we could add, mapped to a blind spot)

Organized by family. Each entry: **what it catches**, **the blind spot it attacks**, **how it lands here**,
and a **tier** (T1 = highest leverage / attacks a real blind spot now; T2 = broadens coverage; T3 =
robustness/operational, mostly D1-era; T4 = meta / test-the-tests).

### 4.1 Directed & symbolic search

- **SMT / bounded model checking for divergence (T1).** *Catches:* any `ours ≠ reference` (or `ours ≠
  from-spec semantics`) that exists within a bounded scope — including the needle random fuzzing would take
  millions of seeds to find. *Attacks:* B1. *Here:* encode the bounded check semantics as constraints and
  ask Z3 *"∃ model+tuples+query where the two disagree?"* — either it returns a minimal counterexample or
  **proves none exists** in scope. The symbolic escalation of §8.3 (enumeration → proof). Z3 ships as a
  WASM npm package callable from Deno (`npm:z3-solver`).
- **Concolic / coverage-guided fuzzing (T2).** *Catches:* deep code paths random generation never reaches.
  *Attacks:* B5, B6. *Here:* drive a coverage-guided fuzzer (Jazzer.js) at the loader, `buildModel`, and the
  evaluator on the bundled output; mutate toward new branch coverage.

### 4.2 Formal specification & model checking

- **Lightweight formal spec as a 4th, truly-independent oracle (T1).** *Catches:* shared semantic
  misunderstandings in the fenced classes. *Attacks:* B1. *Here:* write the OpenFGA rewrite semantics in
  **Alloy** (a bounded relational model-finder — ReBAC *is* relational) or **Quint/TLA+**, and use it as the
  judge *exactly where the external engines are fenced out* (cycles, exclusion-under-recursion,
  wildcard×exclusion). Alloy excels at "find a counterexample to this property over all structures ≤ N".
- **Cheaper variant — a from-spec ground-truth oracle (T1).** *Here:* hand-derive truth tables for the
  fenced cases *from the OpenFGA spec text*, by a different path than the existing reference, and bake them
  as goldens. Lower ceiling than Alloy, far lower cost, still closes B1 partially.
- **Termination & memo-soundness proof sketch (T4).** *Catches:* a class of non-termination / wrong-cache
  bugs by construction. *Here:* a short written argument (and runtime invariants, §4.6) that the cycle fence
  guarantees termination and the memo never returns a value inconsistent with re-resolution.

### 4.3 Concurrency & scheduling

- **Linearizability / interleaving testing (T1).** *Catches:* races between writes and in-flight
  resolutions; memo leakage across concurrent queries. *Attacks:* B3. *Here:* **fast-check's `fc.scheduler()`**
  drives async operations through adversarial interleavings; extend the §8.5 command model to interleave
  write/delete/check/listObjects and assert linearizability against the sequential shadow. Build this
  **before** D1 — it is cheap now and load-bearing later.
- **Deterministic-shuffle & parallel test execution (T2).** *Catches:* hidden inter-test coupling / global
  state. *Here:* `deno test --shuffle` and `deno test --parallel` in CI.

### 4.4 Generative breadth & spec conformance

- **Grammar-based arbitrary-model fuzzing (T1/T2).** *Catches:* whole model shapes the current generators
  can't express. *Attacks:* B5. *Here:* a generator for arbitrary valid OpenFGA type graphs, fed through…
- **…a model-acceptance differential (T1).** *Catches:* `ours accepts ⟺ openfga accepts` violations.
  *Attacks:* B4. *Here:* before the query differential, assert acceptance parity; turn §8.2's silent skip
  into an asserted invariant. One generator + one gate closes B4 and B5 together.
- **Corpus-completeness audit (T2).** *Attacks:* B8. *Here:* import OpenFGA's *other* test suites
  (`abac_tests.yaml`, store-level tests) and measure construct coverage of the corpus against the spec.
- **More external engines (T2).** *Catches:* divergences two engines happen to agree on. *Attacks:* B1.
  *Here:* add **Ory Keto** and **Permify** (both OSS Zanzibar implementations, Docker images) as additional
  differential drivers — each new *independent* implementation is another vote.

### 4.5 Adversarial robustness & resource safety

- **Resource-exhaustion / DoS fuzzing (T2).** *Catches:* hostile models/tuple-graphs that defeat
  memoization or the depth cap and blow CPU/memory. *Here:* a generator biased toward pathological shapes
  (deep computed chains, diamond explosions, huge fan-in) asserting bounded resolution.
- **Asymptotic / complexity testing (T2).** *Catches:* an O(n²) regression that a fixed step-bound on small
  inputs won't trip. *Here:* measure resolution-step *growth* across input sizes and assert the expected
  curve (≈ linear under memoization), not just an absolute ceiling.
- **Fault injection / chaos (T3).** *Catches:* wrong behaviour when the store fails mid-resolution, times
  out, or partially writes. *Attacks:* (future) D1 reliability. *Here:* a `TupleStore` decorator that injects
  failures/latency; assert the engine surfaces a clean error, never a wrong `allow`.
- **Soak / endurance (T3).** *Catches:* slow leaks, memo growth, index drift over millions of ops. *Here:*
  run the §8.5 command model for a very long history in the nightly lane.

### 4.6 Observability-assisted & internal contracts

- **Trace snapshot / approval testing (T2).** *Catches:* "right answer, wrong path," memo regressions,
  behavioural drift. *Attacks:* B6. *Here:* the `Tracer` already exists — snapshot resolution traces for a
  canonical query set and diff them in CI.
- **Internal invariant assertions / runtime contracts (T1, cheap).** *Catches:* silent data-structure
  corruption. *Attacks:* B6. *Here:* assertions active under test — store forward/reverse indexes stay
  mutually consistent; the memo never returns a value that re-resolution contradicts; depth is bounded and
  non-negative. They ride along on *every* existing property/exhaustive run for free, converting silent
  corruption into a located failure.
- **Differential tracing (T3).** *Catches:* engines that agree on the answer but for different reasons.
  *Here:* compare *resolution traces*, not just results, where two structural-mode engines should align.

### 4.7 Meta — testing the tests

- **Whole-suite mutation gauntlet (T1/T4).** *Catches:* a suite that has quietly lost its teeth. *Attacks:*
  the meta-risk behind all of the above. *Here:* §8.6 proves the *corpus* discriminates; extend it to run the
  *entire* suite (property + metamorphic + exhaustive + stateful) against a battery of seeded-wrong engine
  variants and assert each is caught. This is how you prove a *new* technique actually found teeth.
- **Property-test the harness itself (T2).** *Catches:* a bug in the judge. *Here:* assert the normalizer's
  `sortUnique` is idempotent/order-independent and the `compareExpand` comparator is a genuine equivalence
  relation (reflexive/symmetric/transitive) — a buggy comparator can hide real divergences.
- **Flakiness / determinism gate (T2).** *Catches:* non-determinism (ordering, locale, iteration). *Here:*
  run hot tests N× with `--shuffle` and a fixed `--seed`; require identical results.

### 4.8 Static analysis, security & supply chain

- **SAST / custom security queries (T2).** *Here:* **CodeQL** (custom queries for authz-specific taint/logic
  flaws) and **Semgrep** (pattern rules — e.g. forbid `as`/`any` outside tests beyond what `deno lint`
  enforces, flag `??`-swallowed errors) in CI.
- **Dependency & supply-chain scanning (T2).** *Attacks:* B9. *Here:* **OSV-Scanner** (Google) and/or
  **Trivy** over `deno.lock`; pin and audit the npm: deps.
- **Coverage tracking over time (T3).** *Here:* publish `deno coverage` lcov to **Codecov/Coveralls** and/or
  **SonarCloud** so a coverage regression is visible on every PR (complements the absolute G3 floor).

### 4.9 Runtime-fidelity (the deployed artifact)

- **Conformance against the bundle in workerd (T1 once Workers is the target).** *Catches:* bundling and
  Workers-runtime divergences (missing globals, isolate limits, frozen intrinsics). *Attacks:* B7. *Here:*
  run the conformance suite against `dist/engine.js` inside **workerd** / **Miniflare** /
  **@cloudflare/vitest-pool-workers**, not just the source under Deno.

---

## 5. Concrete, engine-specific bug hypotheses (where we'd bet a bug is hiding)

Techniques are abstract; these are falsifiable hypotheses tailored to *this* engine. Each is a high-value
first target for the techniques in §4.

1. **Memo / cycle poisoning.** Construct an `(object, relation, subject)` reachable via *both* a cyclic and
   an acyclic path within one query. Does the cycle's fence-to-`false` poison the shared memo entry that the
   acyclic path should resolve `true`? This is a *classic* Zanzibar-engine bug (OpenFGA has shipped fixes
   here). → targeted property test over diamonds-with-back-edges; SMT search (§4.1).
2. **Exclusion under recursion.** A `difference` whose `subtract` side recurses or cycles — does top-down
   fence-to-false agree with Datalog's stratified negation? The two paradigms are *most likely to disagree*
   exactly here, and it is fenced from the external engines (B1). → Datalog three-way + Alloy (§4.2).
3. **`listObjects` completeness via indirect grants.** Objects granted *only* through a wildcard or computed
   path, with no direct tuple naming them — are they enumerated? (B2.) → a reverse-index `listObjects`
   oracle written differently from the brute-force candidate walk.
4. **Depth-cap boundary semantics.** Off-by-one is tested, but does ours match OpenFGA's *exact* behaviour
   at the cap — terminate-as-false vs error — and is it stable across the version matrix? Cap semantics are
   the kind of thing engines change between releases. → version-matrix differential at the boundary.
5. **Wildcard reached through a userset / arrow.** A typed-wildcard grant inherited via `group#member` or
   `viewer from parent`. Over-grant risk (the security-asymmetric kind, §1). → grammar fuzzing biased to
   wildcard×userset×arrow interaction.
6. **Write/check interleaving (read-your-writes).** Does a check that begins before a concurrent write
   completes observe a *consistent* snapshot, or a torn one? (B3.) → `fc.scheduler` linearizability (§4.3).

---

## 6. Third-party / open-source tooling we can throw at it

Everything below is OSS and either runs on Deno today or wraps the engine from outside. Grouped by purpose,
with Deno-fit and the blind spot it serves.

### 6.1 Already in the toolbox (use more of)

| Tool | Use | Notes |
|------|-----|-------|
| **Deno test runner** | `--trace-leaks` (we hit a real op-leak in §8.2), `--shuffle`, `--parallel`, `--seed` | Native; turn these flags on in CI for free isolation/determinism signal |
| **fast-check** | Property + model-based — **and `fc.scheduler()` for async race testing** (§4.3) | Already a dep; the scheduler is the single most under-used capability we own |
| **deno coverage / deno bench** | lcov + latency baselines | Native; feed lcov to a tracker (below) |

### 6.2 Formal methods & solvers (attack B1 — the fenced classes)

| Tool | Use | Deno fit |
|------|-----|----------|
| **Z3** (`npm:z3-solver`, WASM) | SMT divergence search & bounded proofs (§4.1) | Runs in Deno via `npm:` specifier |
| **Alloy Analyzer** | Bounded relational model-finder; a from-spec oracle for fenced semantics | External (JVM); drive via files / CI job |
| **Quint** (`@informalsystems/quint`) | TLA+-style executable spec + simulator; JS-ecosystem, connects to Apalache | Node/Deno-friendly; the most programmer-approachable formal option |
| **Apalache** | Symbolic (SMT-backed) TLA+ model checker | External (JVM); pairs with Quint |
| **TLA+/TLC** | Classic explicit-state model checking of the resolution algorithm | External (JVM) |

### 6.3 Fuzzing & coverage-guided (attack B5/B6)

| Tool | Use | Deno fit |
|------|-----|----------|
| **Jazzer.js** (`@jazzer.js/core`) | Coverage-guided (libFuzzer) fuzzing of loader/`buildModel`/evaluator | Node-oriented; run against the bundle or via npm compat |
| **fast-check fuzz mode** | Longer, statistics-guided property runs (`fc.statistics`) | Native |

### 6.4 More external differential oracles (attack B1)

| Tool | Use | Integration |
|------|-----|-------------|
| **Ory Keto** | Independent OSS Zanzibar engine → a new `Driver` | Docker image; same pattern as the OpenFGA/SpiceDB drivers |
| **Permify** | Independent OSS Zanzibar engine → a new `Driver` | Docker image |
| **OpenFGA other test suites** | `abac_tests.yaml` etc. for corpus-completeness (B8) | Already have the clone |

### 6.5 Runtime fidelity (attack B7)

| Tool | Use | Deno fit |
|------|-----|----------|
| **workerd** | Run the conformance suite against `dist/engine.js` in the *actual* Workers runtime | Cloudflare OSS runtime |
| **Miniflare / @cloudflare/vitest-pool-workers** | Workers-runtime test harness | Node/Vitest; targets the bundle |

### 6.6 Static analysis, security & supply chain (attack B9)

| Tool | Use | Deno fit |
|------|-----|----------|
| **CodeQL** | Custom authz/taint/logic queries in CI | GitHub-native; supports TS |
| **Semgrep** | Pattern rules (house-rule enforcement, error-swallowing, unsafe casts) | OSS; supports TS |
| **OSV-Scanner** (Google) | Known-vuln scan of dependencies | Reads lockfiles; CI step |
| **Trivy** | SBOM + dependency vuln scan | CI step |
| **Codecov / Coveralls / SonarCloud** | Coverage-trend + quality gates on every PR | Consume `deno coverage` lcov |

### 6.7 Mutation testing

| Tool | Use | Status |
|------|-----|--------|
| **Stryker Mutator** | Source-level mutation (vs our hand-rolled model-level G2) | **No native Deno runner** (recorded in §8.6). Option: run against the npm/bundled output, or keep the model-level catalog + the whole-suite gauntlet (§4.7) as the substitute |

---

## 7. Prioritized roadmap

Sequenced by leverage-per-effort, with the §1 asymmetry (over-grant / non-termination first) and the D1
phase in mind.

**Tier 1 — close the blind spots the suite is structurally blind to (do first):**
1. **Concurrency / `fc.scheduler` linearizability** (§4.3) + the **internal invariant assertions** (§4.6).
   Cheap, attack B3/B6, and are prerequisites for doing D1 safely. *(Also run the memo/cycle-poisoning hunt,
   §5.1.)*
2. **Model-acceptance differential + grammar-based model generator** (§4.4). Closes B4 and widens B5; turns
   §8.2's skip into an invariant.
3. **SMT divergence search (Z3)** or an **Alloy/Quint from-spec oracle** (§4.1/§4.2). The only techniques
   that can *certify* the fenced classes (B1) — pick by appetite (Z3 = directed search over ours-vs-reference;
   Alloy = independent semantic judge).

**Tier 2 — broaden reach:**
4. Trace snapshot tests (§4.6); whole-suite mutation gauntlet (§4.7); more external engines — Keto/Permify
   (§4.4); resource-exhaustion + asymptotic testing (§4.5).
5. CI hygiene: `--trace-leaks` / `--shuffle` / `--parallel`; OSV-Scanner/Trivy; CodeQL/Semgrep; coverage
   trend tracking (§4.8).

**Tier 3 — runtime & operational (with/after D1 + Workers):**
6. workerd bundle conformance (§4.9); fault-injection store decorator + soak (§4.5).

**Exit criterion for "no stone unturned":** every bug class in Appendix A is covered by ≥1 technique with a
*falsification check* (a known-bad variant that the technique provably catches), and the fenced classes (B1)
have ≥1 oracle that is independent of our own authorship.

---

## 8. Residual-risk register (honest limits)

Even with everything above, some risk is irreducible — stating it is part of the assurance:

- **Bounded scopes are not proofs of the unbounded.** SMT/Alloy/exhaustive certify a *scope*; a bug that
  only manifests at scale ≥ N+1 can survive. We mitigate with overlapping bounds and the small-scope
  hypothesis, not a universal proof.
- **The spec is OpenFGA's behaviour, not a frozen standard.** "Correct" means "matches OpenFGA" on the
  common core; OpenFGA can change between versions (hence the version matrix) and has its own bugs. Where we
  *intentionally* differ (the §5 fences), correctness is our own hand-derived judgement.
- **The fenced classes ultimately rest on judgement.** Until an authorship-independent oracle (Alloy/Quint
  from spec) lands, cycles/exclusion-under-recursion/wildcard×exclusion are validated by engines we wrote.
  This is B1 and it is the top of the roadmap for that reason.
- **The deployed artifact is only as tested as §4.9 makes it.** Until workerd conformance runs, "passes
  under Deno" ≠ "correct on Workers."
- **Test infrastructure is code too.** The runner, comparator, generators, and oracles can harbour bugs;
  §4.7 (test-the-tests) bounds but does not eliminate this.

---

## 9. How a reviewer should audit this (Appendix A — bug-class → technique grid)

A skeptical third party can verify coverage by walking this grid: every credible *class* of authorization
bug, and the technique(s) that target it. ✅ = covered today; ◻ = proposed (§ ref).

| Bug class | Covered by |
|-----------|-----------|
| Wrong check on the common core | ✅ five-way differential, property, golden, exhaustive |
| Shared semantic misunderstanding (top-down) | ✅ Datalog oracle; ◻ Alloy/Quint from-spec (§4.2), SMT (§4.1) |
| Wrong answer in a **fenced** class (cycle/exclusion/wildcard×excl) | ✅ ours==reference only — **weak**; ◻ §4.1/§4.2 (B1) |
| `listObjects` incompleteness via indirect grants | ◻ reverse-index oracle (§5.3, B2) |
| Over-grant via negation/wildcard/intersection | ✅ truth-table units, metamorphic monotonicity; ◻ grammar fuzz (§4.4) |
| Model-evolution / orphaned tuples | ✅ §8.8 (engine + reference + datalog + live four-way) |
| Model **acceptance** parity with OpenFGA | ◻ acceptance differential (§4.4, B4) |
| Non-termination / cycle handling | ✅ cycle fence + perf gate; ◻ termination argument (§4.2) |
| Resource exhaustion / DoS | ◻ pathological fuzzing + asymptotic (§4.5, B-DoS) |
| Concurrency / read-your-writes / memo leakage | ◻ `fc.scheduler` linearizability (§4.3, B3) |
| "Right answer, wrong path" / memo regressions | ◻ trace snapshot + invariants (§4.6, B6) |
| Bug only in the deployed bundle/runtime | ◻ workerd conformance (§4.9, B7) |
| Stale / incomplete corpus vs spec | ◻ corpus-completeness audit (§4.4, B8) |
| The suite itself has lost teeth | ✅ G2 corpus mutation; ◻ whole-suite gauntlet (§4.7) |
| Dependency / supply-chain vuln | ◻ OSV-Scanner / Trivy (§4.8, B9) |
| Determinism / flakiness / ordering | ◻ `--shuffle`/`--seed` gate (§4.7) |

The honest reading of this grid today: **functional correctness on the common core is exhaustively
covered; the open frontier is (1) the fenced classes' reliance on our own authorship, (2) concurrency, and
(3) the gap between the tested source and the deployed bundle.** Tier 1 of §7 is precisely those three.
