# Multi-tenant tuple partitioning (Phase 13)

Phase 12 made a single logical store deployable: correct evaluation, persistent tuples (D1), consistency
tokens, versioned models. But one `D1Store`/`D1ModelStore` instance is one store — a real service hosts many
tenants. Phase 13 lets **many logical stores share one D1 database** by partitioning every row with a
`store_id`, mirroring OpenFGA's `/stores/:store_id/...` API.

This is a **schema + routing change with no new evaluation semantics**. The engine never sees `store_id` — it
is baked into the SQL a store instance issues — so the `TupleStore`/`ModelStore` interfaces, the contract
suites, and the differentials are untouched.

---

## The seam: `store_id` in the store, not the interface

`D1Store` and `D1ModelStore` gain a `storeId` constructor argument (default `'default'` for single-store /
embedded use). Every query the instance issues filters by it, and every write binds it:

```ts
new D1Store(env.DB, storeId);        // all tuple SQL scoped to storeId
new D1ModelStore(env.DB, storeId);   // all model SQL scoped to storeId
```

`MemoryStore` is unchanged — one instance is already one store; only the D1-backed stores need the column
because they share one physical database.

## Schema

`store_id` is the **leading column of the primary key** of both tables (and of every index). It MUST be in the
PK, not just a filtered column: the tuples PK is what makes writes idempotent, so without `store_id` in it, the
same tuple under two tenants would collide. Likewise model version ids are **per-store sequences**, so the
models PK is `(store_id, id)`.

```sql
-- tuples
PRIMARY KEY (store_id, object_type, object_id, relation, subject_kind, subject_type, subject_id, subject_relation)
-- models
PRIMARY KEY (store_id, id)            -- id = a per-store zero-padded seq (MAX(seq) WHERE store_id=?)
```

`reset` becomes **per-store** (`DELETE … WHERE store_id=?`) — resetting one tenant must not wipe another.

### Why revise the schema in place (0001/0002) rather than add a migration

`store_id` has to join the primary key, and SQLite cannot `ALTER TABLE` a column into a PK — it would require
recreating the table. Since **nothing has been deployed** (`wrangler.toml` has no real `database_id`, there is
no data), the honest move is to revise `D1_SCHEMA` / `D1_MODELS_SCHEMA` and the `migrations/0001`–`0002`
artifacts to include `store_id` from the start. The migrations remain a faithful mirror of the current schema
constants; this is the v1 multi-tenant schema, not a rewrite of applied history.

## Worker routing

Routes become `/stores/:storeId/{models, write, check, list}`; `/migrate` stays global (it creates the shared
tables). The `storeId` from the path scopes the per-request `D1Store` / `D1ModelStore`. A store is **implicit**
— any id is valid, data simply scopes to it (no stores registry table; OpenFGA's CreateStore-issued ids are a
later nicety). `d1-smoke.test.mjs` proves two stores in one D1 are isolated: each has its own model version and
tuples, and a check in store A never sees store B's data — through real workerd D1.

## What this is NOT

- **A stores registry / auth.** Any `store_id` works; there is no per-store metadata, ownership, or access
  control yet. A deploy would gate `store_id` behind auth at the edge.
- **Cross-store queries.** Every operation is single-store by construction.
