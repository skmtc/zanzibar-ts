# Deploy to Cloudflare Workers + D1

`@zanzibar-ts/core` is designed for the edge: the engine bundles small and runs in-process inside a Cloudflare Worker,
with relationships and models persisted in **D1** (Cloudflare's SQLite). This guide takes you from nothing to a
deployed, multi-tenant authorization service with a versioned model and consistency tokens.

The Worker in `worker/` is a thin HTTP shell over the engine — it wires the D1-backed stores
(`D1Store` + `D1ModelStore`) to a small JSON API. Everything below is grounded in `worker/src/index.ts`, and
the behaviour is exercised end-to-end against real `workerd` + real D1 by `worker/d1-smoke.test.mjs`.

> The example payloads use `curl`; they run against a **deployed** (or `wrangler dev`) Worker, so they are not
> executed by this repo's doc-test gate — but the request/response shapes are taken verbatim from the Worker
> source and covered by the smoke test.

## 1. Prerequisites

- A Cloudflare account and [`wrangler`](https://developers.cloudflare.com/workers/wrangler/) installed
  (`npm i -g wrangler`, then `wrangler login`).
- [Node 24+](https://nodejs.org) and [pnpm](https://pnpm.io) (to build the Worker bundle).

## 2. Create the D1 database

```sh
wrangler d1 create zanzibar-ts-tuples
```

This prints a `database_id`. Put it into `apps/worker/wrangler.toml`, replacing the placeholder:

```toml
name = "zanzibar-ts-authz"
main = "dist/index.mjs"
compatibility_date = "2024-09-23"

[[d1_databases]]
binding = "DB"                 # the Worker reads env.DB
database_name = "zanzibar-ts-tuples"
database_id = "<paste the id from `wrangler d1 create`>"
```

## 3. Create the schema

The schema lives in `apps/worker/migrations/0001_init_tuples.sql` (relationships) and
`apps/worker/migrations/0002_init_models.sql`
(versioned models). Both lead their primary key with `store_id` so many tenants share one database. Apply them
from `apps/worker/` (where `wrangler.toml` lives):

```sh
cd apps/worker
wrangler d1 migrations apply zanzibar-ts-tuples            # local
wrangler d1 migrations apply zanzibar-ts-tuples --remote   # production D1
```

Alternatively, once the Worker is deployed you can create the tables by hitting the global migrate route
(it runs the same schema): `curl -X POST https://<your-worker>/migrate`.

## 4. Build and deploy

```sh
pnpm bundle:worker          # bundles worker/src/index.ts → worker/dist/index.mjs
cd apps/worker && wrangler deploy
```

For local iteration: `wrangler dev` (pair it with `wrangler d1 migrations apply zanzibar-ts-tuples --local`).

## The HTTP API

All data routes are **tenant-scoped**: `/stores/:storeId/...`. The `storeId` partitions tuples and model
versions, so one Worker + one D1 serves many isolated tenants (see [multi-tenant
isolation](../recipes/multi-tenant-isolation.md)). A check loads a model **per request** — the latest version,
or an explicit `model_id` — so it is version-addressable.

| Method & route | Body | Response |
| --- | --- | --- |
| `POST /migrate` | — | `{ "ok": true }` (global; creates the shared tables) |
| `POST /stores/:storeId/models` | `{ "model": <OpenFGA JSON> }` | `{ "modelId": "..." }` |
| `GET /stores/:storeId/models` | — | `{ "models": [ { "id", "model" }, … ] }` |
| `POST /stores/:storeId/write` | `{ "tuples": [...], "model_id"? }` | `{ "ok": true, "written": N, "token": "..." }` |
| `POST /stores/:storeId/check` | `{ "query": {object,relation,subject}, "model_id"?, "consistency"?, "context"?, "contextual_tuples"? }` | `{ "allowed": true \| false }` |
| `POST /stores/:storeId/list` | `{ "query": {object,relation,subject}, … }` | `{ "objects": [...] }` |
| `POST /stores/:storeId/list-users` | `{ "query": {object,relation,subject}, … }` | `{ "users": [...] }` |

Two field-overloading quirks to note (the query is always a `{object,relation,subject}` triple, repurposed per
route):

- **`/list`** puts the object **type** to enumerate in `query.object` (e.g. `"document"`, not `"document:x"`).
- **`/list-users`** puts the **userType** to enumerate in `query.subject` (e.g. `"user"`).

### 1. Store a model (it versions)

The `model` is untrusted OpenFGA JSON — the Worker hardens it with `parseOpenFgaModel` then validates it with
`buildModel` before persisting. Each `POST` creates a new immutable version.

```sh
curl -X POST https://<worker>/stores/acme/models -d '{
  "model": {
    "schema_version": "1.1",
    "type_definitions": [
      { "type": "user" },
      { "type": "document",
        "relations": { "viewer": { "this": {} } },
        "metadata": { "relations": { "viewer": { "directly_related_user_types": [{ "type": "user" }] } } } }
    ]
  }
}'
# → { "modelId": "..." }
```

`GET /stores/acme/models` lists every version; pass a specific `model_id` on any read/write to pin it.

### 2. Write relationships

```sh
curl -X POST https://<worker>/stores/acme/write -d '{
  "tuples": [
    { "object": "document:readme", "relation": "viewer", "subject": "user:anne" }
  ]
}'
# → { "ok": true, "written": 1, "token": "<consistency-token>" }
```

A conditioned tuple carries `condition`: `{ "object": "...", "relation": "...", "subject": "...",
"condition": { "name": "unexpired", "context": { "expiry": "2026-12-31T00:00:00Z" } } }`.

> **`written` counts only what was persisted.** Entries in `tuples` that aren't a valid
> `{object,relation,subject}` triple are **silently dropped** (not rejected), so `written` can be less than
> the number you sent — compare it against your batch size to catch a malformed entry.

### 3. Check

```sh
curl -X POST https://<worker>/stores/acme/check -d '{
  "query": { "object": "document:readme", "relation": "viewer", "subject": "user:anne" }
}'
# → { "allowed": true }
```

A check over a conditioned grant supplies per-request CEL values and (optionally) ephemeral contextual tuples:

```sh
curl -X POST https://<worker>/stores/acme/check -d '{
  "query": { "object": "document:readme", "relation": "viewer", "subject": "user:anne" },
  "context": { "now": "2026-06-09T00:00:00Z" },
  "contextual_tuples": [
    { "object": "document:readme", "relation": "viewer", "subject": "user:anne" }
  ]
}'
```

### 4. List (the reverse questions)

```sh
# which documents can anne view?  (note: the TYPE goes in query.object)
curl -X POST https://<worker>/stores/acme/list -d '{
  "query": { "object": "document", "relation": "viewer", "subject": "user:anne" }
}'
# → { "objects": ["document:readme"] }

# who can view the readme?  (note: the userType goes in query.subject)
curl -X POST https://<worker>/stores/acme/list-users -d '{
  "query": { "object": "document:readme", "relation": "viewer", "subject": "user" }
}'
# → { "users": ["user:anne"] }
```

## Read-your-writes (consistency tokens)

`write` returns a `token`. D1 read-replicas can lag, so to guarantee a follow-up read sees that write, pass the
token back with `consistency`:

```sh
curl -X POST https://<worker>/stores/acme/check -d '{
  "query": { "object": "document:readme", "relation": "viewer", "subject": "user:anne" },
  "consistency": { "mode": "at-least-as-fresh", "token": "<token from write>" }
}'
```

`consistency` is one of `{ "mode": "minimize-latency" }` (default — fastest), `{ "mode": "at-least-as-fresh",
"token": "..." }`, or `{ "mode": "full-consistency" }`. See the
[consistency concept](../concepts/consistency.md) for when to use each.

## Response & error codes

- **`200`** with `{ allowed }` / `{ objects }` / `{ users }` / `{ token }` on success.
- **`422`** `{ "error": "<category>" }` on a read (`check`/`list`/`list-users`) whose query is well-formed but
  can't be evaluated. The body is an [error category](../reference/errors.md), and **every** read-error
  category surfaces as 422 — `condition_error` (a missing CEL parameter), `validation` (a malformed
  `type:id` ref *inside* the query), `max_depth_exceeded`, etc. The Worker does not split these into 4xx
  variants.
- **`422`** `{ "error": "<message>" }` when `POST /models` receives an invalid model.
- **`409`** `{ "error": "no model — POST /models first" }` — you must store a model before reads/writes.
- **`400`** only when the request `query` is not a `{object,relation,subject}` triple at all (a shape error,
  distinct from a well-formed triple carrying an unparseable ref, which is `422 validation`); **`404`** unknown
  route; **`405`** wrong method.

## Operating notes

- **One Worker, many tenants.** `storeId` isolation is enforced in SQL (it leads every primary key and index),
  transparently to the engine. A tuple written under `acme` is invisible to a check under `globex`.
- **Model evolution is version-addressable.** Storing a narrower model and checking an old `model_id` still
  sees the old type restrictions; against the new model, tuples orphaned by the change are ignored at read time
  (see [limits & gotchas](../concepts/limits-and-gotchas.md)).
- **Rate-limit at the edge.** The engine's own resolution is depth-bounded, but you should bound request body
  size and request rate at your Cloudflare configuration (see `SECURITY.md`).
