# Recipe: time-bound (expiring) access

**Goal:** grant access that automatically lapses after a deadline — a share link that expires, a contractor
whose access ends, a "valid until" grant — without a background job to clean up.

The mechanism is a **condition** (ABAC): the grant carries a CEL expression that is re-evaluated on every
check against per-request data. When the deadline passes, the same stored tuple simply stops granting. See the
[caveats & ABAC concept](../concepts/caveats-abac.md) for the full condition language.

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { condition, defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const authz = defineModel((t) => ({
  user: t.type(),
  document: t.type({
    // a viewer's grant is gated by the `unexpired` condition
    viewer: t.assign(t.with('user', 'unexpired')),
  }),
}), {
  // the deadline (`expiry`) is baked into the tuple; `now` is supplied per request
  conditions: {
    unexpired: condition('now < expiry', { now: 'timestamp', expiry: 'timestamp' }),
  },
});

const engine = createEngine(authz);

// grant anne view access until the end of 2026 — `expiry` is baked into the relationship:
await engine.write([{
  object: 'document:q4-plan',
  relation: 'viewer',
  subject: 'user:anne',
  condition: { name: 'unexpired', context: { expiry: '2026-12-31T23:59:59Z' } },
}]);

// before the deadline → allow (pass the current time as `now`):
assertEquals(
  await engine.check({
    object: 'document:q4-plan',
    relation: 'viewer',
    subject: 'user:anne',
    context: { now: '2026-06-09T12:00:00Z' },
  }),
  { ok: true, value: true },
);

// after the deadline → deny. Same tuple, no cleanup — the condition just stops holding:
assertEquals(
  await engine.check({
    object: 'document:q4-plan',
    relation: 'viewer',
    subject: 'user:anne',
    context: { now: '2027-01-01T00:00:00Z' },
  }),
  { ok: true, value: false },
);
```

## A missing parameter is an error, not a deny

If a check omits a parameter the condition needs (here, `now`), the engine returns a **`condition_error`** —
distinct from a deny. This is fail-closed (no access) but observable, so a misconfigured caller is not silently
treated as "denied":

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { condition, defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const engine = createEngine(
  defineModel((t) => ({
    user: t.type(),
    document: t.type({ viewer: t.assign(t.with('user', 'unexpired')) }),
  }), {
    conditions: { unexpired: condition('now < expiry', { now: 'timestamp', expiry: 'timestamp' }) },
  }),
);
await engine.write([{
  object: 'document:q4-plan',
  relation: 'viewer',
  subject: 'user:anne',
  condition: { name: 'unexpired', context: { expiry: '2026-12-31T23:59:59Z' } },
}]);

// `now` was not supplied → the condition cannot be evaluated:
assertEquals(
  await engine.check({ object: 'document:q4-plan', relation: 'viewer', subject: 'user:anne' }),
  { ok: false, error: 'condition_error' },
);
```

## Notes

- **Where each value lives.** Stable, per-grant facts (the `expiry`) are baked into the tuple's `condition`
  context at write time; volatile, per-request facts (`now`) are passed to `check` as `context`. If both supply
  the same parameter, the **tuple's baked value wins** (the request only fills parameters the tuple left unset).
- **Other time-bound shapes.** Use `duration()` for windows (`now < start + duration('1h')`), or compare any
  scalars you pass — the condition is plain CEL over the parameters you declare.
