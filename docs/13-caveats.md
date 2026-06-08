# Conditions / Caveats — CEL (Phase 15) — DESIGN / SCOPING

The engine so far is **ReBAC**: a grant is a pure function of the relationship graph. **Caveats** add
**ABAC**: a tuple can carry a *condition* — a CEL boolean expression over runtime attributes — and the grant
holds only when that expression evaluates true against a per-request **context**. This is the first feature
that makes a check depend on data *outside* the tuple graph, and it is fenced across the whole corpus today
(matrix §4). It is the **largest single semantic expansion** remaining; this document scopes it before any
code.

> Status: **scoping only.** No implementation yet. The open decisions in *§Forks* must be settled first.

---

## What a caveat is (ground truth from `openfga/assets/tests/abac_tests.yaml`)

**Model** — a named condition with typed parameters and a CEL expression; a relation references it with `with`:

```jsonc
// type document { relations { viewer: this } }  with  [user with x_less_than]
"type_definitions": [{ "type": "document",
  "relations": { "viewer": { "this": {} } },
  "metadata": { "relations": { "viewer": {
    "directly_related_user_types": [{ "type": "user", "condition": "x_less_than" }] } } } }],
"conditions": {
  "x_less_than": { "name": "x_less_than", "expression": "x < 100",
    "parameters": { "x": { "type_name": "TYPE_NAME_INT" } } }
}
```

**Tuple** — carries the condition it was written under (and an optional partial context baked at write time):

```jsonc
{ "user": "user:jon", "relation": "viewer", "object": "document:1",
  "condition": { "name": "x_less_than", "context": {} } }
```

**Request** — `check` / `listObjects` / `listUsers` carry a runtime `context` (the parameter values) and may
carry **contextual tuples** (ephemeral tuples that exist only for this request, never persisted):

```jsonc
{ "tuple_key": { ... }, "context": { "x": 10 }, "contextual_tuples": { "tuple_keys": [ ... ] } }
```

**Semantics** (the corpus pins all three):

| `context` | `x < 100` | result |
| --------- | --------- | ------ |
| `{x: 10}` | true | **allow** |
| `{x: 101}` | false | **deny** |
| *(absent)* | param missing | **ERROR** (OpenFGA code 2000) |

The third row is the subtle, critical one: **a conditioned tuple with no value for a required parameter is an
ERROR outcome, not a deny.** A condition is evaluated at the **direct-grant leaf**: when `grantedDirectly`
finds a tuple whose subject matches, and the tuple (or its type restriction `[user with cond]`) carries a
condition, the grant counts only if the condition evaluates true; false skips the tuple; a CEL error (missing
param, type error, divide-by-zero, bad `timestamp()` literal) aborts the whole evaluation with an error.

## The crux: a CEL evaluator

CEL (Google's Common Expression Language) is a real language. The corpus exercises a wide surface
(`openfga-language/tests/data/transformer/{12,97-102,11}`):

- **Types:** int · uint · double · bool · string · bytes · timestamp · duration · ipaddress · `list<T>` ·
  `map<K,V>` · null.
- **Operators:** `< <= > >= == !=`, `+ - * / %`, `&& || !`, `?:` ternary, `in`, indexing `a[k]`.
- **Constructors / functions:** `timestamp("…")`, `duration("…")`, `ipaddress("…")`,
  `.startsWith/.endsWith/.contains/.matches`, `.in_cidr`.
- **Macros:** `list.exists(x, p)`, `.exists_one`, `.all`.

A *full* CEL implementation is a large body of work (lexer → parser → typed evaluator → the standard library).
This is the dominant cost of the phase and the **primary fork** (below). Whatever we build, it returns a
`Result<boolean, ConditionError>` — never throws for an evaluation outcome (missing param / type error are
*values*, mapping to the error tri-state), consistent with the rest of the engine.

## Data-model changes (the ripple)

1. **`@zts/model`** — `OpenFgaCondition` gains `parameters?: Record<string, ConditionParamType>` where
   `ConditionParamType = { type_name: string; generic_types?: ConditionParamType[] }` (`TYPE_NAME_INT`, …,
   `TYPE_NAME_LIST` with a generic). `parse.ts` (§12.2) extends `parseConditions` to read them.
2. **Core `Tuple`** — gains `condition?: { name: string; context?: Record<string, unknown> }`. Ripples through
   `tuple.ts` parse/serialize, `MemoryStore` + `D1Store` (a `condition_name` TEXT + `condition_context` JSON
   column, multi-tenant-aware, §13), the store contract + differential.
3. **`buildModel`** — validate that every relation `condition` and every tuple `condition` names a declared
   condition; surface the parameter types so the evaluator can coerce the context.
4. **Engine API** — `check` / `listObjects` / `listUsers` accept an optional `context: Record<string, unknown>`
   and **contextual tuples**. Contextual tuples ride the existing per-request store seam (`RequestCache` /
   the §11 session): wrap the store in an overlay that adds the ephemeral tuples for the call's lifetime.
5. **Error taxonomy** — a condition failure (missing/invalid param, CEL error) needs a category. **Fork:**
   reuse `validation`, or add `condition_error` to the closed enum (`@zts/model/errors`).

## Oracle strategy (the honest-oracle tension)

The brute-force **reference** interprets the model *independently* of `@zts/core` — that is the boundary that
makes `ours == reference` meaningful. But a second, independently-written CEL evaluator is a large duplicate
effort for low marginal value (both would encode the same CEL spec). And **SpiceDB caveats are a different
language** (not CEL) and **Datalog can't represent CEL** — both must be **fenced** from the caveat leg (matrix
§4, "not portable").

Proposed strategy (mirrors §9.19's from-spec approach for the other fenced classes):

- **Canonical:** `ours == OpenFGA` **live** + **golden replay** of `abac_tests` baked from OpenFGA (the
  everyday offline grounding) — OpenFGA *is* the CEL reference implementation.
- **From-spec:** hand-derived truth tables for the CEL operators/types we implement (an authorship-independent
  judge for the evaluator itself, like §9.19's fenced-class tables).
- **Reference / SpiceDB / Datalog:** fenced from conditioned cases.
- *(Higher-assurance option, deferred: a second independent CEL evaluator in `conformance` so the reference can
  judge conditioned cases too. Big; only if the OpenFGA+from-spec pairing proves insufficient.)*

## Phased plan (Phase 15 — slices)

- **15.1 Design + decisions** — this doc; settle the *§Forks*.
- **15.2 Model layer** — `parameters` on conditions; relation `with` condition; `buildModel` validation; the
  param-type table. (Unfences conditions in `scope-lint`/`validate` for the in-scope subset.)
- **15.3 Tuple + store** — tuple `condition`; parse/serialize; `MemoryStore` + `D1Store` columns; contract +
  differential.
- **15.4 CEL evaluator** — `evalCondition(expr, paramTypes, context) → Result<boolean, ConditionError>` for
  the chosen subset; unit + from-spec operator truth tables; `MAX`-style bounds (no unbounded macro recursion).
- **15.5 Engine** — `context` + contextual tuples on the read methods; condition check at the direct leaf;
  missing-param → error category; the contextual-tuple overlay store.
- **15.6 Drivers + corpus + live** — openfga driver writes conditioned tuples + passes `context` /
  `contextual_tuples`; re-enable `abac_tests`; bake goldens; live `[openfga, ours]` + offline golden replay;
  reference/spicedb/datalog fenced.
- **15.7 Worker + product** — `/check`/`/list`/`/list-users` accept `context` + `contextual_tuples`; real-D1
  smoke; `docs/07` update.

## Forks (settle before 15.2)

1. **CEL scope.** (a) **Common-core subset** — int/uint/double/bool/string/timestamp/duration + comparison /
   logical / arithmetic / `in` / membership + the `timestamp()`/`duration()` constructors; **fence** ipaddress,
   list/map macros (`exists`/`all`), regex `.matches`. Covers the headline `abac_tests` (`x_less_than`,
   `ts_less_than`) and the common product cases; bounded, small bundle, full control; documented extension
   path. (b) **Full CEL** — adopt a vetted CEL library (e.g. `cel-js`) — fastest to *broad* coverage but adds a
   dependency, bundle weight, Workers/Deno-compat risk, and a correctness surface we don't own. **Recommend
   (a)** — it matches the project's hand-built, fully-owned, small-bundle ethos and the "common core first"
   cut line, and live OpenFGA still validates whatever subset we ship.
2. **Error category.** Add `condition_error` to the taxonomy (precise, self-documenting) vs reuse `validation`
   (no enum change, but conflates with model-validation). **Recommend `condition_error`** — caveats are a new,
   distinct failure mode worth naming.
3. **Reference independence.** Accept the OpenFGA-live + golden + from-spec strategy (reference fenced), vs
   build a second independent CEL in `conformance`. **Recommend the former** — the latter is a large duplicate
   for marginal assurance; revisit only if needed.
