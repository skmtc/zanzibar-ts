# Phase 0 — Driver interface

The uniform contract every engine and oracle implements, so the differential runner is
engine-agnostic. Implemented by: the in-process **reference-driver** and **openfga-driver** (Phase 1),
the **ours-driver** (Phase 3 — the single allowed `@zanzibar-ts/core → @zanzibar-ts/conformance` bridge), and the
**spicedb-driver** (Phase 5). Types: `conformance/driver/types.ts`.

This is `CHECKLIST.md §0.3`. It depends on the IR result types (`TriState`, `ExpandTree`,
`SubjectString` — `docs/03 §4–5`) and the error taxonomy (`conformance/normalize/errors.ts`,
`docs/05`).

---

## 1. The interface

```ts
interface Driver {
  name: string;
  expandMode: 'structural' | 'flattened';
  loadModel(model: OpenFgaJsonModel): Promise<void>;
  writeTuples(tuples: readonly Tuple[]): Promise<void>;
  check(req:  { object, relation, user }):        Promise<EngineResult<boolean>>;
  expand(req: { object, relation }):              Promise<EngineResult<ExpandTree>>;
  listObjects(req: { user, type, relation }):     Promise<EngineResult<readonly string[]>>;
  reset(): Promise<void>;
}

type EngineResult<T> = { ok: true; value: T } | { ok: false; error: ErrorCategory };
```

All methods are **async** (engines may be network-backed). `loadModel` accepts **JSON only** — the
DSL is lowered at the test edge (`docs/03 §2`); a driver never sees DSL.

## 2. Results are normalized at the boundary

A driver returns *already-normalized* results so the runner compares apples to apples:

- **Tri-state via `EngineResult`** — `{ok:true,value:true|false}` or `{ok:false,error:<category>}`.
  Evaluation failures (unresolvable relation, depth/cycle) are **`ok:false`**, not thrown. A method
  may `reject` only for genuine transport/setup failure, never for an evaluation outcome.
- **`listObjects` returns a sorted id set** (the total order is defined in `docs/05`).
- **`expand` returns a canonical tree** for `structural` drivers; `flattened` drivers (SpiceDB, whose
  tree shape diverges by design — matrix §5) return their resolved set packed as a single
  `{ kind:'leaf', users }` node, and the runner compares those by **flattened set** only.

The raw-error → `ErrorCategory` mapping is each driver's job (Phase 1+); the closed category enum is
fixed now so the interface is stable.

## 3. Lifecycle — the part that prevents flaky differentials

The runner owns orchestration; the driver honors this contract:

- **Per case:** `loadModel(model)` once, then for each **stage** in order `writeTuples(stageTuples)`,
  running that stage's assertions before the next. Stages are **additive** — stage N sees the tuples
  of stages `< N`; `reset` is **not** called between stages.
- **Between cases:** the runner calls `reset()`, which must clear *all* case state (model + tuples),
  so nothing leaks into the next case. Leakage is the classic silent cause of false agreement /
  disagreement, so `reset` correctness has its own contract test.
- **Isolation strategy is the driver's choice** as long as the above holds:
  - openfga-driver → a **fresh store per case** (decision `01-strategy §7`); `reset` drops it.
  - reference-driver → fresh in-memory state.
  - spicedb-driver (Phase 5) → schema write + delete-all-relationships.

## 4. The contract test suite (runs against *every* driver)

Authored once, parameterized over drivers. Lives with the harness; each driver wires itself in as it's
built (openfga + reference in Phase 1, ours in Phase 3, spicedb in Phase 5).

1. `loadModel` then `check` an unwritten tuple → `ok:true,value:false` (not error).
2. `writeTuples` is idempotent — same tuple twice: no error, no duplicate effect.
3. `check` after writing a direct tuple → `ok:true,value:true`.
4. `listObjects` returns a **sorted** set.
5. `expand` returns the agreed canonical tree (or flattened leaf) for a 2-level union.
6. unresolvable relation → `ok:false` with the expected category, no throw.
7. `reset` clears case state: a tuple written in case A is absent in case B.
8. a 2-stage case sees stage-1 tuples during stage-2 assertions.

## 5. `expandMode` and the comparison matrix

The runner reads `expandMode` to decide how to compare two drivers' `expand` results:

| pair | compare |
|---|---|
| structural ↔ structural | full canonicalized tree (`docs/05`) |
| structural ↔ flattened | flatten both → sorted leaf set |
| flattened ↔ flattened | flattened sets |

`check` and `listObjects` are compared identically regardless of mode.
