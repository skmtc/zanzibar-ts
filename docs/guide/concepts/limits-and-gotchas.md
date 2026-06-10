# Concept: limits & gotchas

`@zanzibar-ts/core` is correctness-saturated on its common feature core, but — like any authorization engine — it has
deliberate non-goals and a few behaviours that surprise newcomers. This page is the honest "what it won't do
and what will trip you up" list. (It is the *user-facing* companion to [`TRUST.md`](../../../TRUST.md), which
is the reviewer-facing residual-risk register.)

## Deliberate non-goals

- **No Watch / changefeed.** There is no "subscribe to authorization changes" stream — a check is a pure
  function of the stored graph at read time. Drive cache invalidation from your own write path instead.
- **Consistency is a freshness *floor*, not a snapshot.** A [consistency token](./consistency.md) guarantees a
  read is *at least as fresh as* a given write; there is no "read the graph as it was at token X" point-in-time
  mode. (A D1 bookmark is a lower bound, not a pinned version.)
- **`listUsers` v1 enumerates concrete users of one type.** You ask "which `user`s hold this relation?"; you
  cannot (yet) filter by a *userset* type (`group#member`) or a wildcard. That is a v1 feature limit — not one
  of the assurance fences below.
- **The condition language is a bounded CEL subset.** No member access (`request.x`), macros, regex, or
  list/map membership — see [caveats & ABAC](./caveats-abac.md). An out-of-subset condition is **rejected when
  the model is built**, not silently mis-evaluated.

## Fenced classes (intentional divergences)

A few model/data shapes are "fenced": they sit outside the part of the space where the full five-way
differential applies, and are instead validated by hand-derived from-spec truth tables (and excluded from the
SpiceDB leg). Behaviour in them is *defined and tested* — it matches OpenFGA / the spec — but it is the area
where assurance rests most on judgement, so it is where a bug report is most valuable:

- **Cyclic schemas** (a relation defined in terms of itself across types).
- **Cyclic membership data** (a tuple graph with a loop — e.g. `group:a#member @ group:b#member` and back).
- **Wildcard × exclusion** (`[user:*]` combined with a `butNot`).
- **Model-evolution narrowing** (tuples orphaned by storing a narrower model — the read-time behaviour
  described [below](#narrowing-a-model-orphans-tuples-read-time-type-restrictions)). Also excluded from the
  SpiceDB leg, but unlike the other three it is additionally confirmed against **live OpenFGA**, so its
  residual risk is the lowest of the four.

(The same four-fence list appears in [`TRUST.md`](../../../TRUST.md)'s residual-risk register — that page is
the canonical statement of what each fence's assurance rests on.)

The evaluator is *sound* on cycles by construction (a cut cycle resolves to **deny**, never an over-grant —
the engine's cycle-soundness rule), so these are correctness-of-the-exact-answer fences, not safety holes.

## Behaviours that surprise people

### A condition only fires if the relation *declares* it

Writing a tuple with a `condition` does **not** make the grant conditional unless the relation's model declares
a conditioned assignable type via `t.with(...)`. If the relation is unconditioned, the engine takes its
byte-identical fast path and the baked condition is **silently ignored** — the grant always holds:

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { condition, defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const engine = createEngine(
  defineModel((t) => ({
    user: t.type(),
    // editor is UNCONDITIONED — it does not declare `t.with('user', 'unexpired')`
    document: t.type({ editor: t.assign('user') }),
  }), {
    conditions: { unexpired: condition('now < expiry', { now: 'timestamp', expiry: 'timestamp' }) },
  }),
);

// the tuple carries a condition, but the relation doesn't accept one → the condition is IGNORED
await engine.write([{
  object: 'document:readme',
  relation: 'editor',
  subject: 'user:anne',
  condition: { name: 'unexpired', context: { expiry: '2000-01-01T00:00:00Z' } }, // long past
}]);

// despite the "expired" condition and no `now` supplied, the grant holds — the condition never ran:
assertEquals(
  await engine.check({ object: 'document:readme', relation: 'editor', subject: 'user:anne' }),
  { ok: true, value: true },
);
```

To make it conditional, declare the conditioned type on the relation:
`editor: t.assign(t.with('user', 'unexpired'))`. (OpenFGA *rejects* the conditioned write to an unconditioned
relation at write time; `@zanzibar-ts/core` is more lenient at the model boundary and ignores it — the safe,
never-over-reject direction.)

### Narrowing a model orphans tuples (read-time type restrictions)

Models are [versioned](./consistency.md). If you store a *narrower* model — one that removes a previously
allowed subject type from a relation — tuples that no longer match are **silently ignored at read time** (they
are not deleted, just no longer followed). So a check against the new model can return `deny` for a subject
that the old model granted, without any tuple changing. This matches OpenFGA's "prior type restrictions
ignored" behaviour. Pin an explicit `model_id` if you need a check evaluated against an older version.

### A relation's subject form is exact

A relation declared `[user:*]` (wildcard) accepts **only** the wildcard subject `user:*` — not a concrete
`user:anne`; one declared `[group#member]` accepts **only** the `group:…#member` userset — not a plain user.
The typed builder enforces this at compile time; at the string boundary a mismatch is an `invalid_tuple`
throw.

### Writes throw; reads return a value

`check` / `listObjects` / `listUsers` return a `Result` (errors are values). `write` / `delete` **throw**
`EvalError` on a malformed tuple — they do not return a `Result`. See the
[error reference](../reference/errors.md) for the full contract.

### Resolution is depth-bounded

A pathological model could otherwise make resolution recurse without bound, so checks are capped at
`EngineOptions.maxDepth`. Exceeding it returns `max_depth_exceeded` (not a crash, not a hang). Raise the cap
for genuinely deep hierarchies; it exists as a DoS guard.

## Where this is validated

Everything above is covered by the test program described in [`TRUST.md`](../../../TRUST.md): the fenced
classes by from-spec truth tables, the surprising behaviours by regression tests, and the whole common core by
the five-way differential. If you find a case that violates what this page promises — especially an
**over-grant** — that is a security report (see `SECURITY.md`).
