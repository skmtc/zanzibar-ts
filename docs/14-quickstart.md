# Quickstart — `@zanzibar-ts/core`

> **Status: SHIPPED (Phase 16.1–16.4).** This file was the aspirational design spec that drove Phase 16; the DX
> it describes is now real. The shipped, executable quickstart lives in the repo-root **`README.md`** (every
> ` ```ts ` block there runs under `deno test --doc`), with how-to recipes in `docs/guide/recipes/` and
> conceptual explanation in `docs/guide/concepts/`. This file is kept as the design-history record (the
> documentation-driven-design artifact); for the live docs, start at the README. The **"What's real today"**
> table at the bottom is now fully ticked.

A TypeScript-native, Zanzibar-style **relationship-based authorization** engine. It runs **in-process** — a
check is a ~microsecond function call, not a network round-trip — and bundles to ~29KB for Cloudflare Workers
and the edge. You define a permission *model*, store *relationships* (tuples), and ask *check* questions.

## Install

```sh
deno add jsr:@zanzibar-ts/core      # Deno
npx jsr add @zanzibar-ts/core       # Node / Bun
```

## 1. Define your model

Describe your types and how permissions are derived — in TypeScript, checked by `tsc`. No hand-written JSON,
no separate schema language to learn, and a typo in a relation name is a **compile error**.

```ts
import { defineModel } from "@zanzibar-ts/core/model";

export const authz = defineModel((t) => ({
  user: t.type(),

  group: t.type({
    // a group's members are users, or members of nested groups
    member: t.assign("user", "group#member"),
  }),

  folder: t.type({
    viewer: t.assign("user", "group#member"),
  }),

  document: t.type({
    parent: t.assign("folder"),
    editor: t.assign("user", "group#member"),
    // a viewer is anyone assigned directly, OR an editor, OR a viewer of the parent folder
    viewer: t.or(
      t.assign("user", "group#member"), // direct grants
      t.from("editor"), // editors can view
      t.arrow("parent", "viewer"), // inherit from the parent folder
    ),
  }),
}));
```

`t.assign(...)` is a directly-assignable relation (`[user]`, `[group#member]`, `[user:*]`); `t.from(r)` reuses
another relation on the same object; `t.arrow(tupleset, rel)` follows a relation to another object and checks
`rel` there; `t.or` / `t.and` / `t.butNot` are union / intersection / exclusion. Under the hood `defineModel`
builds and **validates** the model with the same engine used everywhere else — an invalid model throws at
definition time (a setup fault), with the dangling reference or bad rewrite named.

## 2. Create an engine

In-process with an in-memory store by default; on Workers, hand it a D1-backed store.

```ts
import { createEngine } from "@zanzibar-ts/core";

const engine = createEngine(authz); // in-memory
// On Cloudflare Workers, persisted in D1:
//   import { D1Store } from "@zanzibar-ts/core/store/d1";
//   const engine = createEngine(authz, { store: new D1Store(env.DB) });
```

## 3. Write relationships

Tuples are the data: *who* relates *how* to *what*. Write them as your app creates and shares resources.

```ts
await engine.write([
  { object: "group:eng", relation: "member", subject: "user:anne" },
  { object: "document:readme", relation: "viewer", subject: "group:eng#member" },
  { object: "document:readme", relation: "editor", subject: "user:bob" },
  { object: "document:readme", relation: "parent", subject: "folder:handbook" },
]);
```

## 4. Check

A check returns a `Result` — `{ ok: true, value }` for a decision, `{ ok: false, error }` for an error
category. It **never throws for a decision**, so "deny" and "couldn't decide" are distinct and explicit.

```ts
const decision = await engine.check({
  object: "document:readme",
  relation: "viewer",
  subject: "user:anne",
});

if (decision.ok && decision.value) {
  // ✅ anne is a viewer — via group:eng#member
}
```

The query is type-safe over your model: the relation must exist on `document`, and the object/subject are
constrained to your declared types.

```ts
// ✗ compile error: "viewerr" is not a relation of `document`
await engine.check({ object: "document:readme", relation: "viewerr", subject: "user:anne" });
```

## 5. List — the reverse questions

```ts
// Which documents can anne view?
const docs = await engine.listObjects({ subject: "user:anne", type: "document", relation: "viewer" });
//   docs.value → ["document:readme"]

// Who can view the readme?
const viewers = await engine.listUsers({ object: "document:readme", relation: "viewer", userType: "user" });
//   viewers.value → ["user:anne", "user:bob"]
```

## 6. Conditions (ABAC) — grants that depend on request data

A relationship can carry a **condition**: a CEL expression over per-request values. The grant holds only when
the condition is true. (The condition language is a hand-rolled, bounded CEL subset — scalars, comparison,
arithmetic, logic, `timestamp()`/`duration()` — validated against OpenFGA's cel-go live.)

```ts
import { condition, defineModel } from "@zanzibar-ts/core/model";

export const authz = defineModel((t) => ({
  user: t.type(),
  document: t.type({
    // viewers are granted only while the grant has not expired
    viewer: t.assign(t.with("user", "unexpired")),
  }),
}), {
  // conditions are declared with the standalone `condition` helper (the schema callback's `t` is not in
  // scope here); reference them by name from `t.with(type, name)` above.
  conditions: {
    unexpired: condition("now < expiry", { now: "timestamp", expiry: "timestamp" }),
  },
});

await engine.write([{
  object: "document:readme",
  relation: "viewer",
  subject: "user:anne",
  condition: { name: "unexpired", context: { expiry: "2026-12-31T00:00:00Z" } },
}]);

// Pass the runtime value(s) the condition needs as `context`:
const decision = await engine.check({
  object: "document:readme",
  relation: "viewer",
  subject: "user:anne",
  context: { now: "2026-06-08T00:00:00Z" }, // before expiry → allow
});
```

A **missing required parameter is an error, not a silent deny** — `decision.error === "condition_error"`. You
can also pass **contextual tuples** (`contextualTuples: [...]`) that exist only for this one request.

## Why `@zanzibar-ts/core`

- **In-process / edge.** No server, no network hop — a check is a local function call (~µs), 29KB on Workers.
- **TypeScript-native.** The model is code; queries are type-checked against it.
- **Trustworthy by construction.** Every release is proven by a five-way differential against OpenFGA, SpiceDB,
  a Datalog oracle, and an independent reference evaluator — plus property tests and fuzzing. See `TRUST.md`.

---

## What's real today (and the slice that closes each gap)

This quickstart is the **target**. Against the current `0.0.0`:

| Quickstart shows | Today | Delivered by |
| --- | --- | --- |
| `deno add jsr:@zanzibar-ts/core` | unpublished | **16.1** publish + curated front door |
| `import { createEngine } from "@zanzibar-ts/core"` | per-path imports (`@zanzibar-ts/core/engine`); exports map leaks test shims | **16.1** curated `mod.ts` |
| `defineModel((t) => …)` typed builder | ✅ real at `@zanzibar-ts/core/model` (runtime-equivalent to `buildModel(json)`) | **16.2** typed model builder (done) |
| type-safe `check`/`list`/`listUsers` over the model | ✅ real (floor): `createEngine(defineModel(...))` checks object-type + relation; per-relation subject-type (the ceiling) is a follow-up | **16.3** type-flow into queries (done) |
| this file as a tested README | ✅ shipped: repo-root `README.md` + `docs/guide/{recipes,concepts}` + a runnable `examples/`, all under `deno test --doc` | **16.4** Diátaxis docs + `deno test --doc` (done) |
| `TRUST.md` | the five-way story lives only in `docs/08` | **16.5** trust page |

What **already works today** (the substance the DX wraps): the engine, all of C1–C11 + conditions, `check` /
`expand` / `listObjects` / `listUsers`, the in-memory + D1 stores, consistency tokens, versioned model storage,
multi-tenancy, and the `Result`/`condition_error` semantics — all behind the (string-typed) `@zanzibar-ts/core/engine`
surface. Phase 16 is about the *reach*, not the engine.
