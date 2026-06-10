# Concept: ReBAC & tuples

This page builds the mental model behind `@zanzibar-ts/core`. It explains the *why*; for *how-to* see the
[recipes](../recipes/github-repo-roles.md), and for the API see the [README](../../../README.md).

## The idea: permission is a graph question

Most access decisions are really questions about **relationships**. "Can Anne view this document?" is rarely a
property of Anne alone — she can view it because she's in a group that was granted access, or because she owns
the folder it lives in, or because she's an editor and editors can view. The authority flows along a chain of
relationships.

**Relationship-based access control (ReBAC)** — the model Google's [Zanzibar] paper popularized — represents
exactly that graph and answers reachability questions over it. It generalizes the more familiar models:

- **RBAC** (role-based) is ReBAC where the only relationships are `user → role` and `role → permission`.
- **ABAC** (attribute-based) is ReBAC plus per-request data on the edges — which `@zanzibar-ts/core` supports as
  [conditions](./caveats-abac.md).

So instead of scattering `if (user.role === 'admin' || …)` through your code, you describe the graph once (the
**model**) and store its edges (the **tuples**), then ask the engine.

[Zanzibar]: https://research.google/pubs/pub48190/

## Tuples: the edges of the graph

A **tuple** is a single relationship — an edge — written as three parts:

```
object        relation     subject
document:readme   viewer    user:anne
```

Read it right-to-left: "**user:anne** is a **viewer** of **document:readme**." Every object and subject is a
`type:id` reference. Tuples are the *data* — the dynamic facts your app writes as resources are created and
shared. You will have many of them; they are cheap and idempotent to write.

A subject comes in three shapes — this is what makes the graph more than a flat list:

| Subject form | Example | Meaning |
| --- | --- | --- |
| a concrete user | `user:anne` | one principal |
| a **userset** | `group:eng#member` | *everyone* who has `member` on `group:eng` (an edge to a set) |
| a **wildcard** | `user:*` | every object of that type |

The userset form is the key to indirection: writing `document:readme#viewer @ group:eng#member` grants view to
the whole group, and the group's membership can itself be defined by more tuples (including nested groups). The
engine follows these edges for you.

## The model: how relations are derived

Tuples are facts; the **model** says how a relation is *computed*. A relation is either stored directly or
**rewritten** in terms of others. The [toolkit combinators](../../../README.md#the-model) map one-to-one onto
the rewrite operators:

- **direct** (`t.assign`) — granted by a stored tuple.
- **computed** (`t.from`) — reuse another relation on the same object (`viewer` includes `editor`).
- **arrow / tuple-to-userset** (`t.arrow`) — follow a relation to *another* object and check a relation there
  (a document inherits `viewer` from its `parent` folder).
- **union / intersection / exclusion** (`t.or` / `t.and` / `t.butNot`) — boolean composition.

Together, "stored facts" + "derivation rules" mean you write far fewer tuples than you grant permissions: one
tuple plus a union or an arrow can grant access to thousands of resources.

## What a check actually does

`check(object, relation, subject)` asks: *following the model's rewrite rules over the stored tuples, is there
a path from `subject` to `object#relation`?* The engine resolves the relation's definition — expanding
computed relations, following arrows to other objects, evaluating unions/intersections/exclusions — until it
either finds the subject or exhausts the graph.

Here the grant is doubly indirect — anne is in `eng`, `eng`'s members are members of `all`, and `all`
can view the document — yet the check is a single call. The userset-of-a-userset (`group#member`
appearing in another group's `member`) is what makes nesting resolve transitively:

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const engine = createEngine(defineModel((t) => ({
  user: t.type(),
  group: t.type({ member: t.assign('user', 'group#member') }),
  document: t.type({ viewer: t.assign('user', 'group#member') }),
})));

await engine.write([
  { object: 'group:eng', relation: 'member', subject: 'user:anne' },
  { object: 'group:all', relation: 'member', subject: 'group:eng#member' }, // eng nested inside all
  { object: 'document:readme', relation: 'viewer', subject: 'group:all#member' },
]);

// the engine walks anne → group:eng#member → group:all#member → document:readme#viewer:
assertEquals(
  await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
  { ok: true, value: true },
);
```

## Decisions are values, not exceptions

A check returns a [`Result`](../../../README.md#checking--the-result-shape): `{ ok: true, value: boolean }` for
a decision, `{ ok: false, error }` for a category of *failure to decide* (a malformed request, an unknown
relation, a [condition error](./caveats-abac.md)). This keeps three states distinct that a `boolean` (or a
thrown exception) would conflate: **allow**, **deny**, and **couldn't evaluate** — which matters for a
security primitive, where silently turning an error into "deny" hides misconfiguration.

## The reverse questions

The same graph answers the inverse queries: `listObjects` ("what can this subject access?") and `listUsers`
("who can access this?"). They are defined to agree with `check` exactly — `listObjects` returns precisely the
objects for which `check` would say allow — so there is one source of truth, not three.

## Where to go next

- Put it to work: the [recipes](../recipes/github-repo-roles.md).
- Add per-request data to edges: [caveats & ABAC](./caveats-abac.md).
- Read your own writes on a persistent store: [the consistency model](./consistency.md).
