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

```
zanzibar-root/
  openfga/  spicedb/  openfga-language/   # gitignored read-only oracle clones
  zanzibar-ts/          # our implementation, incl. brute-force reference evaluator
    docs/               # this folder
    conformance/        # portable: corpus (IR) + drivers + generators + normalizer
  docker-compose.yml    # openfga + spicedb, for differential mode
```

`conformance/` **must not depend on the engine implementation**, so it stays an honest oracle —
keep it a separate package/entrypoint even though it lives under `zanzibar-ts/`.

---

## 6. Sequence of attack

| Phase | Goal | Proves |
|---|---|---|
| **0 — Contracts** | IR, driver interface, common-core feature matrix, equivalence/normalization rules | Scope & semantics pinned before code |
| **1 — Stand up oracles** | Docker OpenFGA+SpiceDB; OpenFGA & SpiceDB drivers + OFGA→SpiceDB translator; run existing consolidated corpus through both | Harness works *before* we have an impl |
| **2 — Build corpus** | Import + curate + property generator; freeze goldens from cross-engine agreement | A large, trustworthy oracle exists |
| **3 — Implementation grows in** | Brute-force reference evaluator + our driver + per-component unit tests, TDD against the suite | Real impl, measured continuously |
| **4 — CI lanes** | Fast lane (units + goldens) every commit; heavy lane (differential + fuzz) scheduled | Robustness enforced, not aspirational |

---

## 7. Open decisions

1. **Test runner / toolchain** — Vitest (Node) is the path of least resistance and matches the TS
   SDKs. Confirm, or prefer Deno?
2. **Common-core scope for v1** — start with direct + union/intersection/exclusion + computed
   userset + TTU (proposed), or defer TTU until the harness is proven?
3. **Schema source surface** — depend on `@openfga/syntax-transformer` for DSL parsing, or ingest
   OpenFGA **JSON** models directly and treat the DSL as test-authoring sugar only?
