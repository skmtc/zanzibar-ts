# Phase 0 — Test-case IR schema

The neutral, declarative description of a conformance test case. One IR document is portable across
**every** driver (ours, OpenFGA, SpiceDB) and across **both** run-modes (golden, differential). This
is the contract referenced by `CHECKLIST.md §0.2` and `01-strategy.md §4 (L1, part 1)`.

It **extends OpenFGA's `consolidated_1_1_tests.yaml` shape** (`openfga/assets/tests/`) so imported
cases need minimal reshaping, with three deliberate changes:

1. **The model is JSON, not DSL.** OpenFGA's corpus puts a DSL string in `model:`. Our engine core
   consumes OpenFGA **JSON** models only (decision `01-strategy.md §7`). The IR therefore carries the
   model as JSON; a DSL string is allowed only as *authoring sugar* and is lowered to JSON at the
   test edge (via `@openfga/syntax-transformer`) **before** any driver sees it. No driver ever
   receives DSL.
2. **Expand assertions are added.** OpenFGA's corpus has `checkAssertions` / `listObjectsAssertions`
   / `listUsersAssertions` but no expand. We add `expandAssertions` (canonical, order-independent
   tree). `listUsersAssertions` are **fenced** for v1 (matrix §4) — accepted in the schema, skipped
   by the runner.
3. **Results are tri-state.** Every assertion's expectation is `true | false | error`, not just a
   bool / present-set, so the "error vs false" divergence (matrix §5) is expressible rather than lost.

---

## 1. Document shape

```
TestSuite {
  tests: TestCase[]
}

TestCase {
  name:      string                 // unique within the suite
  scope?:    ConstructTag[]         // e.g. ["C6"] — which common-core constructs it exercises (matrix §2)
  fenced?:   FenceReason            // present ⇒ runner runs it against ≤1 engine, never cross-three (matrix §4/§5)
  stages:    Stage[]                // ordered; later stages see earlier stages' tuples (incremental)
}

Stage {
  model:     ModelSource            // the authorization model in effect for this stage
  tuples:    Tuple[]                // tuples WRITTEN at this stage (additive over prior stages)
  checkAssertions?:       CheckAssertion[]
  expandAssertions?:      ExpandAssertion[]
  listObjectsAssertions?: ListObjectsAssertion[]
  listUsersAssertions?:   ListUsersAssertion[]   // accepted but fenced/skipped in v1
}
```

`stages` is preserved from OpenFGA so a single case can evolve the store. For v1 most curated cases
use exactly one stage; the array shape is kept for import fidelity and future incremental-write cases.

---

## 2. Model source (JSON canonical, DSL as sugar)

```
ModelSource =
  | { json: AuthorizationModel }    // OpenFGA JSON model, schema 1.1 — THE canonical form
  | { dsl:  string }                // OpenFGA DSL text — sugar; lowered to `json` at the test edge

AuthorizationModel = OpenFGA's JSON model:
  { schema_version: "1.1", type_definitions: TypeDefinition[], conditions?: … }
```

Loader contract:

- If `{ dsl }`, the **test-edge loader** calls `@openfga/syntax-transformer` to produce
  `{ json }` and replaces the field before validation. This is the *only* place DSL is parsed.
- If `{ json }`, it is used verbatim.
- Using OpenFGA's own parser for the lowering is intentional: it makes the JSON we feed our engine
  byte-identical to the JSON the live OpenFGA oracle ingests, so a differential disagreement can
  never be blamed on a divergent parser (see `01-strategy.md §7`).
- `conditions` (caveats) in the model are **fenced** (matrix §4); a model carrying them must mark the
  case `fenced: "conditions"`.

---

## 3. Tuple shape

Mirrors OpenFGA's `{ object, relation, user }` triple; `user` is the *subject* (OpenFGA's field name
kept for import fidelity). The subject string has two structured forms:

```
Tuple {
  object:   string     // "<type>:<id>"                e.g. "document:1"
  relation: string     //                              e.g. "viewer"
  user:     Subject     // see below
}

Subject (string-encoded, parsed structurally):
  | "<type>:<id>"                 // direct subject            "user:anne"
  | "<type>:<id>#<relation>"      // userset subject (C4)      "group:eng#member"
  | "<type>:*"                    // typed public wildcard     "user:*"  (basic support; wildcard×exclusion fenced, matrix §5)
```

Parsing rule: split on `@`-free string — `object` part before optional `#`, `relation` after. A
subject with `#` is a **userset**; with `:*` a **wildcard**; otherwise a **direct** subject. The
parser is exhaustively switched over these three forms (no fall-through).

> Note on serialized tuple form elsewhere in the codebase: the canonical wire/string form is
> `object#relation@subject` (e.g. `document:1#viewer@group:eng#member`). The IR uses the
> split-field form above for YAML readability and OpenFGA-import parity; `src/tuple` (CHECKLIST §3.1)
> round-trips between the two.

---

## 4. Assertions (tri-state)

```
TriState = "true" | "false" | "error"

CheckAssertion {
  tuple:       { object, relation, user }    // the (subject, object, relation) being checked
  expectation: TriState                      // OpenFGA bool widened to tri-state
}

ListObjectsAssertion {
  request:     { user: Subject, type: string, relation: string }
  expectation: string[] | "error"           // SORTED set of object ids; [] = empty; "error" = errored
}

ExpandAssertion {                            // NEW — not in OpenFGA corpus
  request:     { object: string, relation: string }
  expectation: ExpandTree | "error"          // canonical, order-independent (see §5)
}

ListUsersAssertion {                         // accepted, FENCED in v1 (matrix §4)
  request:     { object, relation, filters: string[] }
  expectation: Subject[] | "error"
}
```

OpenFGA encodes a false/empty listObjects expectation as an absent/empty list; on import this maps to
`[]`. An expectation of `"error"` is only producible by our IR (OpenFGA's corpus never asserts error),
so imported cases never carry it — it is for curated/generated divergence cases.

---

## 5. Expand tree (canonical form)

Expand returns OpenFGA's `UsersetTree`, which is **SHALLOW** — a single level of the queried
`object#relation`. Computed usersets and TTUs are **pointer leaves**, NOT recursed into (verified
empirically against the live server, 2026-06-04: `expand(can_view)` →
`union[leaf-computed "document:1#viewer", leaf-computed "document:1#editor"]`). Per "match OpenFGA",
our reference + engine produce this same shape, so ours / reference / OpenFGA compare structurally.

```
ExpandTree =
  | { kind: "union",        children: ExpandTree[] }            // children order-independent
  | { kind: "intersection", children: ExpandTree[] }            // children order-independent
  | { kind: "exclusion",    base: ExpandTree, subtract: ExpandTree }   // ORDER-DEPENDENT (base ≠ subtract)
  | { kind: "leaf-users",   users: Subject[] }                  // `this` — directly-stored subjects (sorted)
  | { kind: "leaf-computed", userset: string }                  // computed pointer "object#relation" (no recursion)
  | { kind: "leaf-ttu",     tupleset: string, computed: string }  // C9+ pointer (Phase 4)
```

Canonicalization rules (`conformance/normalize/expand.ts`):

- `leaf-users.users` sorted by total subject order.
- `union` / `intersection` children sorted by a stable structural key — reordering members is equal,
  *changing* members is unequal.
- `exclusion` is **not** symmetric: swapping `base`/`subtract` compares **unequal**.

There is no pure tree→resolved-set "flatten": a `leaf-computed` is an unresolved pointer. A
resolved-set comparison (needed for SpiceDB, whose expand shape differs) is a Phase 5 concern.

---

## 6. Construct & fence tags

```
ConstructTag = "C1" | "C2" | … | "C11"        // matrix §2; v1 in-scope = C1–C8

FenceReason =
  | "conditions" | "consistency" | "model-versioning" | "list-users" | "watch"   // matrix §4
  | "cycle" | "max-depth" | "wildcard-exclusion"                                  // matrix §5 (excluded)
```

The runner uses these to decide coverage: an unfenced case must agree across all three engines (once
ours exists); a fenced case runs against our impl plus at most one engine, or is skipped, per the
reason. A case whose `scope` includes any of C9–C11 is **out of the first pass** (still loads;
deferred until CHECKLIST §3.8).

---

## 7. Validation rules (structural, pre-run)

Checked by the IR validator (`conformance/ir`, tests in CHECKLIST §0.2) before any engine runs:

1. `name` unique within the suite.
2. Every `tuple.relation` and every assertion `relation` exists on the referenced type in the stage's model.
3. Every `tuple.object` / subject type is a defined type in the model.
4. A tuple may **not** be written to a purely-computed relation (empty `assignableTypes` after
   normalization — matrix §1 invariant). Writing one is a validation error, not a runtime error.
5. `expectation` of `error` is only legal on assertion kinds that define it (all four do).
6. A model containing `conditions` ⇒ the case must be `fenced: "conditions"`.
7. `scope` tags, if present, must be consistent with the constructs the model actually uses
   (advisory check; warns rather than fails to avoid coupling the validator to full model analysis).

Validation is intentionally **engine-independent** and lives in `conformance/` — it must not import
`src/` (the honest-oracle boundary, `01-strategy.md §5`).

---

## 8. Worked example (C2 direct, from OpenFGA `this`, lowered to IR)

```yaml
tests:
  - name: c2-direct-single-type
    scope: [C2]
    stages:
      - model:
          dsl: |                       # sugar; lowered to { json } at the test edge
            model
              schema 1.1
            type user
            type document
              relations
                define viewer: [user]
        tuples:
          - { object: document:1, relation: viewer, user: user:aardvark }
        checkAssertions:
          - { tuple: { object: document:1, relation: viewer, user: user:aardvark }, expectation: "true" }
          - { tuple: { object: document:2, relation: viewer, user: user:aardvark }, expectation: "false" }
        listObjectsAssertions:
          - { request: { user: user:aardvark, type: document, relation: viewer }, expectation: [ "document:1" ] }
        expandAssertions:
          - request: { object: document:1, relation: viewer }
            expectation: { kind: leaf, users: [ "user:aardvark" ] }
```

This is the shape `conformance/ir/types.ts` encodes (discriminated unions for `ModelSource`,
`Subject`, every assertion's `expectation`, and `ExpandTree`); no `any`, no `as` outside tests.
