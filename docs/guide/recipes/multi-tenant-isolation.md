# Recipe: multi-tenant isolation

**Goal:** run authorization for many independent tenants (customers, workspaces, orgs) so that one tenant's
relationships can never leak into another's checks — even when they share one model and one database.

There are two layers to isolation, depending on how you deploy.

## In-process: one engine per tenant

The simplest isolation is structural: each tenant gets its own engine over its own store. Tuples written to one
never exist in the other, so a check can only ever see its own tenant's graph.

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const authz = defineModel((t) => ({
  user: t.type(),
  document: t.type({ viewer: t.assign('user') }),
}));

// each call to createEngine gets a fresh in-memory store → independent tenants
const acme = createEngine(authz);
const globex = createEngine(authz);

// the same subject id means different people in different tenants
await acme.write([{ object: 'document:report', relation: 'viewer', subject: 'user:anne' }]);

// acme sees the grant:
assertEquals(
  await acme.check({ object: 'document:report', relation: 'viewer', subject: 'user:anne' }),
  { ok: true, value: true },
);

// globex does NOT — its store is empty. No cross-tenant leak:
assertEquals(
  await globex.check({ object: 'document:report', relation: 'viewer', subject: 'user:anne' }),
  { ok: true, value: false },
);
```

This is ideal when tenants are cheap to keep separate — e.g. an in-memory store per request, or a distinct
backing database per tenant.

## Shared database: partition by `storeId`

When many tenants share **one** Cloudflare D1 database, the D1 store partitions every tenant behind a
`storeId`. It leads the primary key of both the tuple and model tables, so every query is scoped to one tenant
by construction — a tenant can neither read nor overwrite another's tuples, and each tenant's model versions
are an independent sequence.

```ts ignore
import { createEngine } from '@zanzibar-ts/core';
import { D1Store } from '@zanzibar-ts/core/store/d1';

// `env.DB` is the D1 binding; the second argument is the tenant's storeId.
function engineForTenant(env: { DB: D1Database }, tenantId: string) {
  return createEngine(model, { store: new D1Store(env.DB, tenantId) });
}

// Each request resolves its tenant (from the subdomain, a JWT claim, the path, …) and gets an engine
// scoped to that tenant. A write under `acme` is invisible to a check under `globex`, and vice versa.
const acme = engineForTenant(env, 'acme');
const globex = engineForTenant(env, 'globex');
```

> The `D1Store` block above needs a live D1 binding, so it is illustrative rather than executed here.
> Cross-`storeId` isolation against a real D1 is proven by the Worker smoke test
> (`apps/worker/test/d1-smoke.test.ts`, run inside workerd): a tuple written under one `storeId` is not
> visible to a check under another, and per-store model version sequences are independent. The Worker
> exposes this as `/stores/:storeId/{models,write,check,list}`.

## Choosing a layer

- **Engine-per-tenant** (in-memory or DB-per-tenant) — strongest isolation, simplest mental model; best when
  tenant count is bounded or each tenant already has its own datastore.
- **Shared D1 + `storeId`** — one database, many tenants; best for high tenant counts on Workers where a
  database per tenant is impractical. Isolation is enforced in SQL, transparently to the engine.

Both leave the engine itself unchanged — isolation is a property of the **store**, not the evaluator.
