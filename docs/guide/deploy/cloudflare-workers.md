# Deploy to Cloudflare Workers + D1

`@zanzibar-ts/core` is designed for the edge: the engine bundles small and runs in-process inside a Cloudflare Worker,
with relationships and models persisted in **D1** (Cloudflare's SQLite). This guide takes you from nothing to a
deployed, multi-tenant authorization service with a versioned model and consistency tokens.

The Worker in `apps/worker/` is a thin HTTP shell over the engine — it wires the D1-backed stores
(`D1Store` + `D1ModelStore`) to a small JSON API. Everything below is grounded in `apps/worker/src/index.ts`,
and the behaviour is exercised end-to-end against real `workerd` + real D1 by the smoke suite
(`apps/worker/test/d1-smoke.test.ts`, run inside workerd via `@cloudflare/vitest-pool-workers`).

> The example payloads use `curl`; they run against a **deployed** (or `wrangler dev`) Worker, so they are not
> executed by this repo's doc-test gate — but the request/response shapes are taken verbatim from the Worker
> source and covered by the smoke test.

## 1. Prerequisites

- A Cloudflare account and [`wrangler`](https://developers.cloudflare.com/workers/wrangler/) v3+
  installed (`npm i -g wrangler`, then `wrangler login`).
- [Node 24+](https://nodejs.org) and [pnpm](https://pnpm.io).
- This repo, cloned and installed: `git clone https://github.com/skmtc/zanzibar-ts && cd zanzibar-ts && pnpm install`
  (the Worker bundle is built from the workspace).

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
wrangler d1 migrations apply zanzibar-ts-tuples --local    # the local dev database
wrangler d1 migrations apply zanzibar-ts-tuples --remote   # production D1
cd ../..                                                   # back to the repo root for the next step
```

Alternatively, once the Worker is deployed you can create the tables by hitting the global migrate route
(it runs the same schema): `curl -X POST https://<your-worker>/migrate`.

## 4. Build and deploy

From the repo **root** (`pnpm bundle:worker` is a root workspace script — it fails from inside
`apps/worker/`):

```sh
pnpm bundle:worker          # bundles apps/worker/src/index.ts → apps/worker/dist/index.mjs
cd apps/worker && wrangler deploy
```

`wrangler deploy` prints the Worker's URL — that is the `https://<worker>` in every example below.
For local iteration: `wrangler dev` (against the `--local` database from step 3).

> Deploying publishes an **open** endpoint. For anything beyond a throwaway experiment, put the
> [step 5](#5-secure-the-worker--required-before-real-use) gate in place **before** the first
> deploy — including before using step 3's `POST /migrate` alternative.

## 5. Secure the Worker — required before real use

> ⚠️ **The Worker ships with no authentication.** Every route below — including
> `POST /stores/:storeId/write`, which grants access, and the global `POST /migrate` — is open to
> anyone who can reach the URL. Deploying it unprotected hands control of your authorization graph
> to the internet. It is a thin reference shell; adding auth is *your* deployment step, in one of
> these shapes:

- **Don't expose it at all (recommended).** Call the Worker from your other Workers via a
  [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)
  and remove its public route (`wrangler.toml` `workers_dev = false`, no `routes`). The authz API is
  then reachable only from your own code, which is the right default for an internal primitive.
- **Cloudflare Access.** Route the Worker on a custom hostname, then in the Zero Trust dashboard:
  create a [service token](https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/),
  add an [Access application](https://developers.cloudflare.com/cloudflare-one/policies/access/)
  for that hostname, and attach a policy that requires the token. **Also set
  `workers_dev = false`** — Access protects the routed hostname only; if the default
  `*.workers.dev` URL stays enabled, the Worker remains fully open there.
- **A bearer-token gate in the Worker.** Minimal and self-contained. Create the secret from
  `apps/worker/` (`wrangler secret put AUTH_TOKEN` — a
  [Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/)), add
  `AUTH_TOKEN: string` to the `Env` interface in `apps/worker/src/index.ts`, and reject
  unauthenticated requests at the top of its `fetch` handler — then re-run `pnpm bundle:worker`
  and `wrangler deploy`:

```ts ignore
// first lines of the fetch handler in apps/worker/src/index.ts
const auth = request.headers.get('authorization');
if (auth !== `Bearer ${env.AUTH_TOKEN}`) {
  return Response.json({ error: 'unauthorized' }, { status: 401 });
}
```

Whichever you choose, also scope *who may use which tenant*: the Worker itself treats `:storeId` as
opaque — nothing stops an authenticated caller naming another tenant's `storeId`. Derive the
`storeId` from the caller's identity instead of trusting the path — e.g. issue one bearer token per
tenant and check `path storeId === the token's tenant` in the gate above, read it from a verified
JWT claim, or (service bindings) have the calling Worker pass its own tenant id.

## The HTTP API

> The routes below assume you have completed [step 5](#5-secure-the-worker--required-before-real-use)
> — unauthenticated, they are an open writable authorization store.

All data routes are **tenant-scoped**: `/stores/:storeId/...`. The `storeId` partitions tuples and model
versions, so one Worker + one D1 serves many isolated tenants (see [multi-tenant
isolation](../recipes/multi-tenant-isolation.md)). A check loads a model **per request** — the latest version,
or an explicit `model_id` — so it is version-addressable.

| Method & route | Body | Response |
| --- | --- | --- |
| `POST /migrate` | — | `{ "ok": true }` (global; creates the shared tables) |
| `POST /stores/:storeId/models` | `{ "model": <OpenFGA JSON> }` | `{ "modelId": "..." }` |
| `GET /stores/:storeId/models` | — | `{ "models": ["<modelId>", …] }` — version **ids** only, newest first |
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

`GET /stores/acme/models` lists every version **id** (newest first — it does not return the model
bodies); pass a specific `model_id` on any read/write to pin it.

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

> **`written` counts the shape-valid triples submitted — not rows inserted.** Entries in `tuples`
> that aren't a `{object,relation,subject}` triple at all are **silently dropped**, so `written` can
> be less than the number you sent — compare it against your batch size to catch those. Two caveats:
> a duplicate of an already-stored tuple still counts (the insert is idempotent), and a shape-valid
> tuple the **model** rejects (an unparseable ref, a non-assignable relation) is *not* dropped — the
> engine's write throws and the whole request fails with `400`.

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
- **`400`** when the Worker can't act on the request at all: a non-JSON body, a read `query` that is
  not a `{object,relation,subject}` triple (a shape error — distinct from a well-formed triple
  carrying an unparseable ref, which is `422 validation`), or a **write** whose tuple the engine
  rejects (`write` throws `invalid_tuple` rather than returning a category — see the
  [error reference](../reference/errors.md)); **`404`** unknown route; **`405`** wrong method.

## Operating notes

- **One Worker, many tenants.** `storeId` isolation is enforced in SQL (it leads every primary key and index),
  transparently to the engine. A tuple written under `acme` is invisible to a check under `globex`.
- **Model evolution is version-addressable.** Storing a narrower model and checking an old `model_id` still
  sees the old type restrictions; against the new model, tuples orphaned by the change are ignored at read time
  (see [limits & gotchas](../concepts/limits-and-gotchas.md)).
- **Rate-limit at the edge.** The engine's own resolution is depth-bounded, but you should bound request body
  size and request rate at your Cloudflare configuration (see `SECURITY.md`).
