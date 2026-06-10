# `@zanzibar-ts/core` public API (finalized — Phase 3)

The engine's public surface — the actual *product*. Finalized in Phase 3 (`CHECKLIST §3.7`) now that
the evaluator exists and is three-way green (`ours == openfga == reference`). It reads naturally for an
in-process embed (the eventual Workers target) while leaving room for an async store (D1 later).

---

## Shape

```ts
// @zanzibar-ts/core/model/build
function buildModel(json: OpenFgaJsonModel): Result<Model, ModelError>;

// @zanzibar-ts/core/engine
function createEngine(model: Model, options?: EngineOptions): Engine;

interface EngineOptions {
  store?: TupleStore;   // defaults to an in-memory store (@zanzibar-ts/core/store/memory)
  maxDepth?: number;    // resolution depth cap; defaults to 25 (OpenFGA's documented default)
  tracer?: Tracer;      // optional resolution-path recorder (@zanzibar-ts/core/eval/trace); off by default
}

interface Engine {
  write(tuples: readonly TupleInput[]): Promise<ConsistencyToken>;
  delete(tuples: readonly TupleInput[]): Promise<ConsistencyToken>;
  check(req: CheckRequest, consistency?: Consistency): Promise<Outcome<boolean>>;
  expand(req: { object; relation }, consistency?: Consistency): Promise<Outcome<ExpandTree>>;
  listObjects(req: ListObjectsRequest, consistency?: Consistency): Promise<Outcome<readonly string[]>>;
  listUsers(req: ListUsersRequest, consistency?: Consistency): Promise<Outcome<readonly string[]>>;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ErrorCategory };
// §15: a tuple may be written `with` a condition; the read methods accept a per-request CEL context.
interface TupleCondition { name: string; context?: Record<string, unknown> }
interface TupleInput { object: string; relation: string; subject: string; condition?: TupleCondition }
interface RequestContext { context?: Record<string, unknown>; contextualTuples?: readonly TupleInput[] }
interface CheckRequest extends RequestContext { object; relation; subject }
interface ListObjectsRequest extends RequestContext { subject; type; relation }
interface ListUsersRequest extends RequestContext { object; relation; userType }
```

- **Consistency / zookies (Phase 11, `@zanzibar-ts/core/store/session`, `docs/09`):** `write`/`delete` return a
  `ConsistencyToken` (an opaque freshness floor — the D1 Session bookmark / a zedtoken); the read methods
  accept an optional `Consistency` (`minimize-latency` (default) · `at-least-as-fresh(token)` ·
  `full-consistency`). Both are additive supersets — callers that ignore the return and omit the argument
  see the pre-Phase-11 behaviour. The plumbing rides the async `TupleStore` seam via the optional
  `SessionStore` capability; a plain store (e.g. `MemoryStore`) is wrapped always-fresh, so the in-memory
  embed pays nothing.

- **Conditions / caveats — ABAC (Phase 15, `@zanzibar-ts/core/eval/cel`, `docs/13`):** a tuple may be written `with`
  a CEL `condition` (`TupleInput.condition`); the read methods accept an optional per-request `context`
  (parameter values) and ephemeral `contextualTuples` (request-only tuples, never persisted, via a read-only
  overlay store). The condition is evaluated at the direct-grant leaf: true → grant, false → skip the tuple, a
  CEL error (missing/invalid param, type error) → the `condition_error` category. The tuple's write-time baked
  context WINS over the request context (the request fills only params the tuple left unset — OpenFGA
  semantics). Purely additive: an unconditioned model that omits `context` is byte-identical to pre-Phase-15.
  The CEL subset is hand-rolled (no JS `eval`); out-of-subset constructs are rejected at `buildModel`.
- **Async methods** even though resolution is in-process — the store may be async (D1). The in-memory
  store resolves immediately. (A sync fast path for the pure in-memory Workers embed is deferred; it
  was an open question and is not needed for correctness — the Phase 6 baseline shows single-digit-µs
  in-process checks, ample headroom, so the sync path stays unbuilt.)
- **Optional eval trace** (`@zanzibar-ts/core/eval/trace`, Phase 6): pass a `CollectingTracer` to record the
  resolution path (each `(object, relation, subject)` sub-check, memo hits, cycle fences) + derived
  stats (`resolves`, `memoHits`, `maxDepth`, `hitRate`). Off by default; used for triaging differential
  mismatches and as the CPU-budget gate (resolution-step count is the deterministic work proxy). The
  engine bundles to ~29KB for `--platform=browser` (Workers-deployable; `deno task bundle`) — ~20KB pre-§15
  plus the hand-rolled CEL evaluator; the cel-js dev-oracle (149KB) is never bundled.
- **Results, not exceptions, for evaluation outcomes.** Both the value and the errored variants are
  carried by `Outcome<T>` (the errored side holds an `ErrorCategory`). `buildModel` likewise returns a
  `Result` so model-validation failures are values. Genuine programming/transport faults still throw.
- **`Outcome<T>` is structurally identical to the conformance `EngineResult<T>`** — that is what makes
  the `ours-driver` a thin rename adapter (`Tuple.user` → `subject`), the single allowed
  `core → conformance` bridge.

## Resolved Phase-3 questions

- **Shared types live in `@zanzibar-ts/model`** (a tiny third workspace package). It owns `OpenFgaJsonModel`
  (input), `ExpandTree` (output), and `ErrorCategory`. Both `@zanzibar-ts/core` and `@zanzibar-ts/conformance` depend
  on it; conformance re-exports the moved types so its public surface is unchanged. This keeps the
  engine off conformance entirely (`core ⇏ conformance`) except the ours-driver — sharing a *structural
  type* is not sharing *logic*, so the honest-oracle boundary holds (the reference still interprets
  OpenFGA JSON independently).
- **Sync vs async check:** kept async (store-agnostic). No sync surface in v1.
- **`exports` map (no barrel):** `./engine`, `./result`, `./order`, `./tuple/*`, `./model/*`,
  `./store/*`, `./eval/*`, `./driver/ours`. The model JSON / expand-tree / error types are imported
  from `@zanzibar-ts/model`.

## Internal IR (matrix §1)

`buildModel` lowers each OpenFGA relation to `{ name, assignableTypes, rewrite }` on a single canonical
name (the SpiceDB relation/permission split is reconstructed internally, never surfaced). It validates
dangling computed/type references and the assignable⇔`this` invariant, returning the first failure as a
categorized `ModelError`. See `@zanzibar-ts/core/model/types`.

## Evaluator (CHECKLIST §3.4–3.6)

`check` walks the rewrite tree depth-first, composing the set operators over the traversal mechanics:
a per-query memo keyed by `(object, relation, subject)`, cycle fencing via an in-progress sentinel on
that key, and a depth counter incremented on computed/userset hops (cap → `max_depth_exceeded`).
`expand` mirrors OpenFGA's **shallow** tree (computed/TTU are pointer leaves). `listObjects` admits the
candidate objects of the requested type for which `check` resolves true (so
`listObjects == { o : check(o) }` by construction). `ours == reference` is property-tested to a
1000-seed floor for check / listObjects / expand; TTU (C9–C11) is Phase 4.

## Relationship to the driver interface

The conformance **`ours-driver`** (`@zanzibar-ts/core/driver/ours`) is the thin adapter from this API to the
`Driver` interface (`docs/04`). It is the single allowed `core → conformance` bridge; this API itself
stays conformance-agnostic.
