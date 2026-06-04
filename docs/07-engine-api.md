# Phase 0 — `@zts/core` public API (sketch)

The engine's public surface — the actual *product*. A sketch now (core is a placeholder); finalized in
Phase 3 (`CHECKLIST §0.6`/§3.7) once the evaluator exists. It must read naturally for an in-process
embed (the eventual Workers target) while leaving room for an async store (D1 later).

---

## Shape

```ts
// @zts/core
import type { OpenFgaJsonModel } from '@zts/conformance/ir/openfga-model'; // shared model JSON type

// 1. Build a validated, normalized model from OpenFGA JSON (matrix §1: { assignableTypes, rewrite }).
function buildModel(json: OpenFgaJsonModel): Result<Model, ModelError>;

// 2. Create an engine over a model + a tuple store (in-memory now; D1 later, same contract).
function createEngine(model: Model, store?: TupleStore): Engine;

interface Engine {
  write(tuples: readonly Tuple[]): Promise<void>;
  check(req: { object: string; relation: string; subject: string }): Promise<Decision>;
  expand(req: { object: string; relation: string }): Promise<Expansion>;
  listObjects(req: { subject: string; type: string; relation: string }): Promise<ObjectList>;
}
```

- **Async methods** even though resolution is in-process — the store may be async (D1). In-memory
  resolves immediately.
- **Results, not exceptions, for evaluation outcomes.** `Decision = { allowed: boolean }` and the
  errored variants carry an `ErrorCategory` (the taxonomy in `conformance/normalize/errors.ts`, which
  core re-derives independently — it must not import conformance at runtime, only the JSON-model type
  via a shared types package decision in Phase 3). Transport/programming errors may throw.
- `buildModel` returns a `Result` so model validation failures are values, not throws.

## Open questions for Phase 3 (do not resolve now)

- Where the shared `OpenFgaJsonModel` + `ErrorCategory` types live so **both** `core` and
  `conformance` can use them without violating the honest-oracle boundary (likely a tiny third
  package, e.g. `@zts/model`, that both depend on — keeps `core ⇏ conformance` clean).
- Sync vs async `check` surface for the pure in-memory path (a sync fast path may be worth exposing
  for the Workers embed).
- The `exports` map: `./engine`, `./model`, `./errors` (no barrel).

## Relationship to the driver interface

The conformance **`ours-driver`** (Phase 3) is a thin adapter from this API to the `Driver` interface
(`docs/04`). It is the single allowed `core → conformance` bridge; this API itself stays
conformance-agnostic.
