# Concept: coming from OpenFGA or SpiceDB

If you already run (or know) OpenFGA or SpiceDB, you know 90% of `@zanzibar-ts/core` — it
implements the same Zanzibar model, and on the common feature core it is
[differentially tested](../../../TRUST.md) to agree with both. This page maps the vocabulary and
flags the places where behaviour or scope differs, so your existing mental model transfers
without surprises.

## Vocabulary map

| OpenFGA | SpiceDB | `@zanzibar-ts/core` |
| --- | --- | --- |
| authorization model (DSL / JSON) | schema (`.zed`) | model — [`defineModel`](../../../README.md#the-model) (typed builder) or `buildModel` (OpenFGA JSON, byte-compatible) |
| relationship tuple | relationship | tuple — `{ object, relation, subject }` |
| `Check` | `CheckPermission` | `engine.check(...)` → a [`Result`](../reference/errors.md) value |
| `ListObjects` | `LookupResources` | `engine.listObjects(...)` |
| `ListUsers` | `LookupSubjects` | `engine.listUsers(...)` (v1: concrete users of one type) |
| `Write` (one body of `writes` + `deletes`) | `WriteRelationships` (touch/delete updates) | two calls: `engine.write([...])` / `engine.delete([...])` — both idempotent, no combined batch |
| `Expand` | `ExpandPermissionTree` | `engine.expand(...)` — OpenFGA-shaped **shallow** tree |
| caveat / condition | caveat | [condition](./caveats-abac.md) — a bounded CEL subset |
| contextual tuples | caveat context | `contextualTuples` on a read |
| store | permission system | `storeId` (D1 multi-tenancy) or simply an engine instance |
| consistency param / zookie | zedtoken (consistency) | [`ConsistencyToken`](./consistency.md) + the three read modes |
| `Watch` | `Watch` | **absent** — a deliberate [non-goal](./limits-and-gotchas.md) |
| type-bound public access `[user:*]` | wildcard | `'user:*'` in `t.assign` |
| userset `group#member` | subject relation | `'group#member'` in `t.assign` / as a tuple subject |

Model-language mapping in one line each: OpenFGA's `define viewer: [user] or editor or viewer from
parent` is `viewer: t.or(t.assign('user'), t.from('editor'), t.arrow('parent', 'viewer'))`;
SpiceDB's `relation`s are the assignable parts (`t.assign`) and its `permission`s are the computed
rewrites (`t.or` / `t.from` / `t.arrow` — SpiceDB's `->`).

## Porting a model

- **From OpenFGA:** don't port by hand —
  [`@zanzibar-ts/dsl` lowers your DSL text directly](../recipes/migrate-from-openfga-dsl.md), and
  if your source of truth is the JSON model, `buildModel` ingests it verbatim:
  `import { buildModel, createEngine } from '@zanzibar-ts/core'` then
  `const built = buildModel(yourOpenFgaJson)` — it returns a `Result` you branch on (see the
  [error reference](../reference/errors.md) for a worked example). (Don't confuse the
  `@zanzibar-ts/model` support package — shared type definitions — with the `@zanzibar-ts/core/model`
  subpath the docs import `defineModel` from; application code wants the latter.)
- **From SpiceDB:** there is no automated bridge; rewrite the schema with `defineModel`. The shape
  carries over mechanically — here SpiceDB's
  `definition document { relation editor: user; permission view = editor + org->admin }` becomes:

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const authz = defineModel((t) => ({
  user: t.type(),
  organization: t.type({ admin: t.assign('user') }),
  document: t.type({
    org: t.assign('organization'),
    editor: t.assign('user'), //                 relation editor: user
    view: t.or(
      t.from('editor'), //                       permission view = editor
      t.arrow('org', 'admin'), //                                + org->admin
    ),
  }),
}));

const engine = createEngine(authz);
await engine.write([
  { object: 'document:plan', relation: 'org', subject: 'organization:acme' },
  { object: 'organization:acme', relation: 'admin', subject: 'user:rae' },
]);

// rae is an org admin, so she gets `view` through the arrow (SpiceDB's `->`):
assertEquals(
  await engine.check({ object: 'document:plan', relation: 'view', subject: 'user:rae' }),
  { ok: true, value: true },
);
```

## Behavioural differences to know about

- **Decisions are values, not status codes or exceptions.** Every read returns
  `{ ok: true, value }` (allow/deny) or `{ ok: false, error }` — "deny" and "couldn't decide" never
  conflate. A missing condition parameter is a `condition_error`, where OpenFGA's API surfaces an
  evaluation error and a misconfigured client might read "deny". See the
  [error reference](../reference/errors.md).
- **A conditioned write to an unconditioned relation is accepted and the condition is ignored** —
  OpenFGA *rejects* that write. If you rely on OpenFGA's stricter write-time validation, re-check
  your write paths. Details in [limits & gotchas](./limits-and-gotchas.md).
- **The CEL subset is bounded.** No member access (`request.x`), macros, regex, or lists/maps —
  out-of-subset caveats are rejected at model build, and you reshape them by passing the extracted
  scalar as a parameter. See [caveats & ABAC](./caveats-abac.md).
- **Consistency is a freshness floor, not a snapshot.** A token means "at least this fresh" — like
  a zedtoken used for `at_least_as_fresh`, but there is no SpiceDB-style `at_exact_snapshot`. See
  [the consistency model](./consistency.md).
- **`expand` is OpenFGA-shaped** — one level, with pointers to computed/TTU sub-trees — not
  SpiceDB's recursively resolved tree.
- **Fenced classes.** A few corners (cyclic schemas, cyclic membership data, wildcard × exclusion,
  model-evolution narrowing) intentionally follow OpenFGA where SpiceDB differs, and carry a
  different assurance story — see [limits & gotchas](./limits-and-gotchas.md) and
  [TRUST.md](../../../TRUST.md).
- **No Watch / changefeed.** Drive cache invalidation from your own write path.

## What you gain in trade

No server, no sidecar, no network hop: the engine runs inside your process at function-call
latency, the model is TypeScript checked against your queries, and on Workers the
[D1 store](../deploy/cloudflare-workers.md) gives you durable multi-tenant storage with the same
consistency-token semantics. And because the model IR *is* OpenFGA's JSON, the door back to a
hosted engine stays open if you outgrow in-process.
