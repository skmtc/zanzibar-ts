# Zanzibar-TS — Strategy & Decisions

Status: **planning** (no implementation yet). This document is the running record of
what we've decided and why. It is the source of truth; if code and this doc disagree,
one of them is wrong on purpose — say which.

---

## 1. Goal

Build a **self-owned, TypeScript-native ReBAC (Zanzibar-style) authorization engine**.

- **Self-owned** — we control the implementation, not a wrapper around a hosted service.
- **TS-native** — runs in the JS/TS runtime; eventual target is Cloudflare Workers
  (edge / in-process), not a separate Go service.
- **Robust** — correctness is the headline requirement. The plan is *test-first*: build a
  trustworthy oracle before the engine, and grow the engine toward a suite that already passes.

### Explicit non-goals (for now)

- **No storage layer yet.** D1 is deferred. The first store is in-memory behind a storage
  contract; the contract's tests get reused verbatim when D1 arrives.
- **No consistency layer yet.** zookies/zedtokens are deferred. When we add them, they map
  onto **Cloudflare D1 Session bookmarks** (the bookmark *is* the zedtoken), not a hand-rolled clock.

---

## 2. Convergence decision: OpenFGA (primary) + SpiceDB (secondary)

We **converge on OpenFGA** as the canonical model language, internal IR shape, and primary
differential oracle. SpiceDB stays as a *secondary* oracle and as the design north-star for the
(deferred) consistency layer.

### Why OpenFGA is the convergence target

It hands us reusable **TypeScript** parts that SpiceDB only ships in Go:

1. **A parser we don't write** — `@openfga/syntax-transformer` parses the model DSL ↔ JSON in TS.
2. **A ready-made internal IR** — OpenFGA models have a clean canonical **JSON** form.
3. **Oracle data already in OpenFGA shape** — `openfga/assets/tests/consolidated_1_1_tests.yaml`.
4. **Simpler model for v1** — fewer concepts to get correct on the first pass.

### The decisive tiebreaker

SpiceDB's headline advantage is its **consistency model** (zedtokens, new-enemy protection) —
exactly the part we deferred, and which we'll re-express on D1 bookmarks anyway. Choosing SpiceDB
would mean paying its Go-tooling cost today for an advantage we aren't using yet and won't reuse.

### The idea we steal from SpiceDB

Its **relation-vs-permission split**, adopted as an *internal normalization*. OpenFGA blends
"stored" and "computed" into one relation; SpiceDB forces them apart. The split is cleaner
implementation discipline (separates what's in the store from what's derived), so internally we
normalize every OpenFGA relation into `{ directly-assignable types, rewrite expression }` —
reconstructing SpiceDB's split inside an OpenFGA-surfaced engine. See `02-feature-matrix.md`.

### What this commits us to

- Canonical language + IR + primary oracle: **OpenFGA**.
- Secondary oracle: **SpiceDB** — differential testing needs two independent engines; SpiceDB-
  divergent cases on the common core are treated as *fenced*, not bugs.
- When semantics disagree on the common core, **we match OpenFGA**.
- Future consistency north-star: SpiceDB's model, re-expressed on D1 bookmarks.

---

## 3. Are SpiceDB and OpenFGA the same? (summary)

Same family, not the same engine. Shared: tuple store + schema graph-walk, union/intersection/
exclusion, computed usersets, tuple-to-userset. Divergent in ways that shape the harness:

| Dimension | SpiceDB | OpenFGA | Cross-testable? |
|---|---|---|---|
| Core graph semantics | tuple store + schema walk | same | ✅ common core |
| relations vs permissions | **hard split** | **blended** | ⚠️ translatable (main impedance) |
| Set operators | `+ & -` | `or / and / but not` | ✅ (edges differ) |
| Tuple-to-userset | `parent->view` | `view from parent` | ✅ mostly |
| Wildcards / public | `user:*` | `[user:*]` | ⚠️ edges differ |
| Conditions | caveats (CEL) | conditions (CEL) | ❌ engine-specific |
| Consistency | zedtokens, snapshot reads | weaker, no client token | ❌ fundamentally different |
| Model versioning | mutable, in-place | immutable, versioned | ❌ driver-load differs |
| List APIs | LookupResources / LookupSubjects | ListObjects / ListUsers | ⚠️ naming/completeness |
| Cycle / max-depth | own defaults | own defaults | ❌ normalize or exclude |

---

## 4. Testing methodology — three layers

The governing idea: **build the oracle before the implementation.** Treat OpenFGA and SpiceDB as
two independent mature oracles; make "do we agree with both?" a mechanical, repeatable question.

```
 L1    CONFORMANCE / DIFFERENTIAL
       one portable corpus → ours · OpenFGA · SpiceDB ; assert agreement

 L1.5  BRUTE-FORCE REFERENCE ORACLE (in-process)
       deliberately dumb, obviously-correct evaluator ; property tests: ours == reference

 L2    UNIT TESTS
       tuple parser · each rewrite op · cycle/depth/memo mechanics · model validation
```

**L1.5 is the secret weapon.** A second, deliberately naive evaluator (no caching, exponential is
fine) is trustworthy by inspection. It enables **property-based testing fully in-process** — random
valid model + tuples + query, assert real evaluator == brute-force — with no Docker, on every save.
The external engines then verify our *semantics* are right, not merely internally consistent.

### Layer 1 — the four hard parts

1. **Neutral test-case IR** — one declarative `{ model, tuples, assertions }`. Assertions cover
   `check`→bool, `expand`→tree, `listObjects`→set. We extend OpenFGA's consolidated YAML shape.
2. **Driver interface** — uniform `loadModel · writeTuples · check · expand · listObjects`,
   implemented for ours, OpenFGA (`@openfga/sdk`), SpiceDB (`@authzed/authzed-node`).
3. **Model translation (riskiest part)** — OpenFGA DSL is the source of truth; a translator emits
   SpiceDB schema **restricted to the common core**. The blended→split rewrite is the part with
   real logic (see `02-feature-matrix.md`).
4. **Result normalization** — define the equivalence relation up front: set ordering, expand-tree
   canonicalization, error-vs-`false`, cycle/depth behavior. Maintain a documented list of
   "known divergences" that are excluded rather than reconciled.

### Two run-modes (don't conflate)

- **Golden mode** — expected results baked into the corpus; no engine needed; runs every commit.
- **Differential mode** — corpus run live against OpenFGA + SpiceDB (Docker); assert all engines
  agree with each other and with the goldens; heavier; scheduled / pre-release.
- Workflow: differential mode **generates and validates** the goldens → commit goldens → fast lane
  runs goldens → periodic differential catches drift.

### Corpus sourcing — three streams, one format

1. **Imported** — OpenFGA consolidated tests + SpiceDB fixtures, translated into the IR.
2. **Curated** — hand-authored canonical scenarios (Google-Docs sharing, GitHub roles, multi-tenant,
   role hierarchies); double as documentation.
3. **Generated** — property/fuzz generator emitting random valid models + tuples + queries; use
   **cross-engine agreement as the oracle** (don't need the "right" answer — if both mature engines
   agree and we don't, we're wrong); freeze interesting failures as regression goldens. Highest-value
   robustness technique here.

### Layer 2 — unit targets (known from the architecture)

- **Tuple model** — parse/serialize `object#relation@subject`, userset form, equality, validation; round-trip props.
- **Model layer** — consume `@openfga/syntax-transformer` output; relation validation; dangling-ref detection.
- **Rewrite operators in isolation** — `this`, computedUserset, tupleToUserset, union, intersection, exclusion.
- **Traversal mechanics** — cycle detection, depth cap, memoization (keys, hit/miss), fan-out concurrency.
- **In-memory tuple store** — behind a storage contract reused later for D1.

---

## 5. Repo layout

A **Deno workspace (monorepo)**, structured like the `@std` library — one config at the root, each
unit is its own package with a scoped `@zanzibar-ts/*` name and an explicit `exports` map (no barrel
`mod.ts` files; modules are exported individually for isolation + faster resolution).

```
zanzibar-root/
  openfga/  spicedb/  openfga-language/   # gitignored read-only oracle clones
  docker-compose.yml                      # openfga + spicedb, for differential mode
  zanzibar-ts/                            # === workspace root (deno.json: workspace + shared tasks/deps) ===
    docs/
    core/                                 # @zanzibar-ts/core  — the engine (+ brute-force reference evaluator)
    conformance/                          # @zanzibar-ts/conformance — portable corpus (IR) + drivers + generators + normalizer
```

Conventions (enforced project-wide):

- **Imports:** absolute via each package's `@/` alias (`@/ir/types.ts`), never deep relative `../../`.
  Cross-package uses the scoped name (`@zanzibar-ts/core`).
- **No barrel files.** Public surface is the `exports` map in each package's `deno.json`.
- **Honest-oracle boundary:** `@zanzibar-ts/conformance` **must not import `@zanzibar-ts/core`**, so the
  harness stays independent of the engine it tests. Separate packages make a violation a loud,
  explicit cross-package import (CI-greppable) rather than a quiet relative path.

---

## 6. Sequence of attack

**SpiceDB is deferred** (decision 2026-06-04, §7): OpenFGA is the base and canonical oracle; the
*second* oracle in early phases is the in-process **brute-force reference**, not SpiceDB. SpiceDB
joins later (Phase 5) as an independent third check. The detailed line-by-line plan is in
`CHECKLIST.md`; this table is the shape.

| Phase | Goal | Proves |
|---|---|---|
| **0 — Contracts** | IR, driver interface, normalization + error taxonomy, fixtures, engine-API sketch | Scope & semantics pinned before code |
| **1 — OpenFGA oracle + harness** | Docker OpenFGA; loader (DSL→JSON + server round-trip); OpenFGA driver; **brute-force reference**; runner; goldens | Harness works *before* our engine, on 2 independent oracles |
| **2 — Build corpus** | Import + curate + fast-check generator; freeze goldens from OpenFGA↔reference agreement | A large, trustworthy oracle exists |
| **3 — Engine grows in** | Tuple/model/store, evaluator (check/expand/listObjects), `ours-driver`; TDD to `ours == OpenFGA == reference` | Real impl, three-way green |
| **4 — TTU second pass** | Fold in C9–C11 (tuple-to-userset + nesting) | Full common core |
| **5 — SpiceDB corroboration** | SpiceDB driver + OFGA→SpiceDB translator (blended→split); 4-way differential | Independent check on our *understanding* of semantics |
| **6 — Performance** | Benchmarks, memo hit-rate, Workers CPU-budget smoke, eval trace | Edge-deployable, measured |
| **7 — CI lanes** | Fast lane (verify + goldens) every commit; heavy lane (differential + fuzz) scheduled | Robustness enforced, not aspirational |

---

## 7. Decisions (resolved 2026-06-04)

These three were the open decisions blocking Phase 0 detail. Settled:

1. **Test runner / toolchain → Deno.** Matches the user's other Deno/SKMTC work; native TS, built-in
   test runner, JSR. We accept the extra friction of consuming the Node-oriented TS SDKs from Deno
   via `npm:` specifiers (a non-issue in practice — Deno consumes npm packages cleanly).
2. **v1 common-core scope → C1–C8 first**, TTU (C9–C11) folded in as a second pass once the harness
   and the blended→split translator are proven on the simpler set. (Confirms the proposal in
   `02-feature-matrix.md §6`.)
3. **Schema source surface → JSON IR in the core; DSL→JSON at the test edge only.** The engine core
   consumes OpenFGA **JSON** models exclusively — `loadModel` never accepts DSL text, so the core
   takes **no dependency on OpenFGA's parser** and stays self-owned / Workers-native. The DSL is
   parsed *only* in the test-authoring / CLI layer via `@openfga/syntax-transformer`, lowered to JSON
   before it reaches the engine.

   **Why keep `@openfga/syntax-transformer` at the edge rather than write our own DSL parser:** during
   the differential phase, using OpenFGA's own parser to produce the JSON guarantees the model we feed
   our engine is byte-identical to the one we feed the live OpenFGA oracle. A hand-rolled DSL→JSON
   lowering could diverge and pollute the differential signal — we'd no longer know whether a
   disagreement came from the engine or the parser. The edge dependency is isolated to dev/test deps
   and trivially swappable later if we ever want our own DSL surface.

### Follow-on decisions (resolved 2026-06-04)

A second round, after re-affirming "**OpenFGA is the base; SpiceDB contributes one idea (the
persisted/derived split), already internalized**":

4. **SpiceDB is deferred to Phase 5**, not a Phase-1 co-oracle. Early phases use **OpenFGA
   (canonical) + an in-process brute-force reference** as the two oracles. SpiceDB's value is being a
   genuinely *independent* implementation that catches errors in our *understanding* of OpenFGA — a
   self-authored reference shares our blind spots — so it's worth keeping, but not worth paying its
   (translator-heavy) cost before the core is proven. Still satisfies "oracle before implementation"
   (OpenFGA + reference are both built first).
5. **The brute-force reference lives in `@zanzibar-ts/conformance`** and interprets OpenFGA JSON
   *independently* (it does not reuse core's model layer), so it stays an honest oracle. The **only**
   `core → conformance` bridge is the `ours-driver` adapter (in core). Dependency direction is
   strictly `core → conformance`; conformance never imports core.
6. **Expand comparison:** structural-tree equivalence (after canonicalization) is asserted only
   between **ours, the reference, and OpenFGA**. SpiceDB's expand tree differs by design, so SpiceDB
   is compared by **flattened resolved-set** (or fenced). See matrix §5.
7. **OpenFGA per-case isolation:** a **fresh store per case** (idiomatic; stores are cheap and built
   for isolation) — correctness of the differential signal over speed (heavy lane is scheduled).
8. **Property/fuzz library: `fast-check`** — seeded reproducibility + shrinking for free; the
   generator's oracle is `reference == OpenFGA`, so the library carries no semantic weight.
