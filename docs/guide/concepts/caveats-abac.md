# Concept: caveats & ABAC (conditions)

Plain ReBAC answers "is there a relationship?" Sometimes the answer also depends on *request data*: access only
during business hours, only below a spending limit, only from a given region, only until a deadline. A
**condition** (OpenFGA calls it a caveat) attaches such a rule to a grant, turning a static edge into one that
holds only when an expression is true. This is `@zanzibar-ts/core`'s **ABAC** layer.

For the hands-on version see the [time-bound access recipe](../recipes/time-bound-access.md); this page
explains the model, the language, and the trust story.

## A condition is a predicate on an edge

A condition is a named [CEL] boolean expression over typed **parameters**. A tuple can be written *with* a
condition; the grant counts only when the expression evaluates to `true` at check time. The parameters are
filled from two places — values **baked into the tuple** at write time, and values **passed to the check** as
`context`.

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { condition, defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const authz = defineModel((t) => ({
  user: t.type(),
  document: t.type({ viewer: t.assign(t.with('user', 'in_window')) }),
}), {
  // access holds only within `window` after `start`
  conditions: {
    in_window: condition('now < start + window', {
      now: 'timestamp',
      start: 'timestamp',
      window: 'duration',
    }),
  },
});

const engine = createEngine(authz);
await engine.write([{
  object: 'document:launch',
  relation: 'viewer',
  subject: 'user:anne',
  // the grant's fixed facts are baked into the tuple
  condition: { name: 'in_window', context: { start: '2026-06-09T00:00:00Z', window: '3600s' } },
}]);

// `now` is supplied per request; 30 minutes in → inside the 1-hour window → allow:
assertEquals(
  await engine.check({
    object: 'document:launch',
    relation: 'viewer',
    subject: 'user:anne',
    context: { now: '2026-06-09T00:30:00Z' },
  }),
  { ok: true, value: true },
);
```

[CEL]: https://github.com/google/cel-spec

## The language: a bounded CEL subset

The condition language is a **hand-rolled, bounded subset** of CEL — deliberately small, because every operator
shipped is one that must be proven correct against the oracles. What's in scope:

- **Scalars:** `int` / `uint` (64-bit), `double`, `bool`, `string`, `null`, and `timestamp()` / `duration()`.
  A `timestamp` parameter is passed as an **RFC 3339** string (`'2026-12-31T00:00:00Z'`); a `duration` as a
  Go-style string (`'3600s'`, `'1h'`, `'90m'`).
- **Comparison:** `==` `!=` `<` `<=` `>` `>=`. Ordering works across numeric types; equality is same-type.
- **Arithmetic:** `+` `-` `*` `/` `%` (same-type; `timestamp + duration` is allowed, as above).
- **Logic:** `&&` `||` `!`, with CEL's commutative error-absorption (`false && error` is `false`).

What's **fenced** (rejected at model-definition time, fail-closed): member/field access (`request.time`),
macros (`.exists`, `.all`), regex (`.matches`), list/map literals and membership (`x in [...]`), and IP-address
helpers. A model using them is rejected by `defineModel`/`buildModel` rather than silently mis-evaluated. If you
need one of these, reshape the rule into the subset (pass the already-extracted scalar as a parameter) rather
than reaching for the full language.

Evaluation is a **parsed-AST tree-walker** — no JavaScript `eval`, no `Function` — and depth-bounded, so a
condition can't run arbitrary code or blow the stack.

## Errors are values, fail-closed

A condition that can't be evaluated — a **missing required parameter**, a type mismatch, an overflow — does
**not** silently deny. The check returns `{ ok: false, error: 'condition_error' }`, distinct from a deny
(`{ ok: true, value: false }`). This is fail-closed (no access is granted) *and* observable, so a caller that
forgot to pass `now` learns it's misconfigured instead of seeing a confusing "denied".

When a parameter is supplied in **both** the tuple's baked context and the request context, the **tuple's value
wins** — the request only fills parameters the tuple left unset. Bake the per-grant facts (the `expiry`, the
`window`); pass the volatile per-request facts (`now`, the amount being spent).

## Why you can trust it

A custom expression evaluator inside a security primitive is exactly the kind of code that must not be merely
"tested." This one is held to a **triple oracle**:

1. **From-spec truth tables** — hand-derived from the CEL specification, independent of the implementation.
2. **A differential against `cel-js`** — an independent CEL engine, on curated cases plus thousands of
   generated boolean expressions. (`cel-js` is a dev/test-only dependency; it is **never bundled** or shipped.)
3. **Live against OpenFGA's `cel-go`** — the same conditioned models and contexts run end-to-end against
   OpenFGA, asserting `ours == cel-go`.

Out-of-subset constructs are rejected up front, the evaluator never `eval`s, and ambiguous type situations
fail closed. See the [trust story](../concepts/rebac-and-tuples.md) for how the whole engine is gated, and the
internal `docs/13-caveats.md` for the full design rationale.

## When to reach for a condition

- **Yes:** time windows, expiry, spend limits, region/tier gates — anything that's a *predicate over request
  data* layered on top of an existing relationship.
- **No:** structural facts that are really relationships ("is a member of", "is the parent of"). Model those as
  tuples — they're cheaper, listable, and don't need per-request data.
