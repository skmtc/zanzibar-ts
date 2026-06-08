# Persistent / versioned model storage (Phase 12)

The engine takes a built `Model` (`buildModel(json)`), and the Worker (§10.6/§11) embeds **one** model as a
constant. A deployable service stores authorization models — **per logical store, versioned** — so a tenant
can publish a new model without a redeploy, and a `check` can name the exact version it was written against.

This mirrors OpenFGA: every `WriteAuthorizationModel` returns an immutable `authorization_model_id`; reads
either omit it (use the latest) or pin one. Versioning is what makes the engine's **model-evolution**
semantics (§8.8 — read-time type-restriction filtering) addressable: write v1, write tuples, narrow to v2, and
a `check` against v2 ignores tuples orphaned by the new model — but a `check` against v1 still honours them.

This is a **new persistence concern alongside the tuple store**, introduced the same disciplined way: a pinned
contract first (in-memory), then D1 additively, then a differential, then Worker wiring. **The engine is
unchanged.**

---

## `ModelStore` (the contract)

```ts
interface StoredModel { readonly id: string; readonly model: OpenFgaJsonModel }

interface ModelStore {
  put(model: OpenFgaJsonModel): Promise<string>;   // store a NEW immutable version; returns its id
  get(id: string): Promise<OpenFgaJsonModel | undefined>;
  latest(): Promise<StoredModel | undefined>;       // the newest version, or undefined if none
  list(): Promise<readonly string[]>;               // version ids, NEWEST FIRST
  reset(): Promise<void>;
}
```

- **Each `put` is a new version** — even of an identical model (immutable history, OpenFGA semantics). It never
  mutates or dedupes.
- **The store persists, it does not validate semantics.** `buildModel` remains the semantic gate; a `put`
  takes an already-typed `OpenFgaJsonModel`. (The Worker validates untrusted JSON at its edge — §12.4 — via
  the structural parser §12.2 then `buildModel`, before `put`.)
- **Version id:** a monotonic, zero-padded sequence string, so **lexicographic order = creation order** — no
  `Date.now()`/random needed (deterministic + testable). The in-memory store keeps a counter; D1 derives it
  from the table (`MAX(seq)+1` / an autoincrement column).

## In-memory vs D1

`MemoryModelStore` holds typed `OpenFgaJsonModel` objects directly — **no serialization at this layer**, so it
sidesteps JSON re-hydration entirely; it is the contract reference and the differential's left-hand side.

`D1ModelStore` (§12.3) persists the model as JSON **TEXT** in a `models` table and must re-hydrate it on read.
That re-hydration — untrusted JSON → typed `OpenFgaJsonModel` — needs a **structural parser**
(`parseOpenFgaModel`, `core/model/parse.ts`, §12.2): structural shape only, NOT semantics (`buildModel` still
owns that; the two compose). It lives in **`core`** — only `D1ModelStore` and the Worker consume it, and
conformance has its own loader, so core is the right home (it reuses core's `Result`/`ModelError`). The
Worker's `POST /models` endpoint uses the very same parser to accept untrusted model JSON. No `any`/`as`: every
value is reached through `unknown` guards and the result is constructed fresh from validated primitives
(unknown extra fields dropped), with depth-bounded recursion so an over-deep model is rejected, not a crash.

## What this is NOT (yet)

- **Multi-tenant tuple partitioning.** The `tuples` table has no `store_id`; one `D1Store`/`D1ModelStore`
  instance is one logical store. Routing many stores onto one database (a `store_id` column on tuples + models)
  is the step *after* this one.
- **Caveats / ListUsers.** Both presuppose a stored, versioned model and per-store routing; they come later.

## Worker shape (§12.4)

`POST /models {model}` → structural-parse → `buildModel` (reject invalid → 400) → `put` → `{ modelId }`.
`check`/`write`/`list` accept an optional `model_id` (else the latest), loading + building the named version
per request from the `ModelStore`. The embedded `MODEL` constant is dropped. `d1-smoke.test.mjs` (§12.5) posts
two versions and shows a check is version-addressable across a §8.8 narrowing, through real workerd D1.
