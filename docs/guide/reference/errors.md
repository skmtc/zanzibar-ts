# Reference: errors

`@zanzibar-ts/core` distinguishes a **decision** ("denied") from a **failure to decide** ("couldn't evaluate"), and it
uses two different mechanisms depending on the operation. This page is the exhaustive reference for both.

## Two contracts

| Operation | On failure | Why |
| --- | --- | --- |
| **Reads** — `check` / `listObjects` / `listUsers` / `explain` / `expand` | return a `Result` — `{ ok: false, error: ErrorCategory }` (a **value**, never thrown) | a decision must never become an uncaught exception; "deny" and "couldn't decide" stay distinct |
| **Writes** — `write` / `delete` | **throw** `EvalError` (e.g. category `invalid_tuple`) | a malformed tuple is a programming/setup fault at the call site, surfaced eagerly |
| **Model construction** — `buildModel` | returns a `Result` — `{ ok: false, error: ModelError }` | building a model is a fallible parse you branch on |
| **Model construction** — `defineModel` / `modelFromDsl` | **throw** (`ModelDefinitionError` / `DslError`) | these sit at module top-level where a throw is the right contract |

The asymmetry is deliberate: a `check` is on the hot path and its outcome (including an error) is data you route;
a `write` of a malformed tuple, or an invalid model at startup, is a bug to fix, not a runtime branch.

## The error categories

Every read error and every `ModelError` / thrown engine error carries one of these
`ErrorCategory` values (exported as `ERROR_CATEGORIES` for exhaustive handling):

| Category | Meaning | Surfaces from |
| --- | --- | --- |
| `validation` | a malformed model or request — rejected before evaluation (e.g. an object ref with no `type:id` form, an out-of-subset CEL parameter type) | `check`/`list*` (bad request) · `buildModel` · `parseOpenFgaModel` |
| `type_not_found` | a referenced object/subject **type** is not declared in the model | `buildModel` (and `defineModel`, which wraps it) |
| `relation_not_found` | a referenced **relation** is not defined on the type (e.g. a dangling computed userset) | `buildModel` / `defineModel` |
| `invalid_tuple` | a tuple is structurally invalid, or written to a non-assignable relation | **thrown** by `write` / `delete` |
| `max_depth_exceeded` | resolution exceeded the depth cap (`EngineOptions.maxDepth`) — a guard against pathological models | `check`/`list*` |
| `cycle_detected` | a model or data cycle that cannot resolve to a definite answer | **reserved** — the evaluator fences a cut cycle to `deny` rather than erroring (cycle soundness; see [limits & gotchas](../concepts/limits-and-gotchas.md)), so `@zanzibar-ts/core` does not currently emit this category |
| `unsupported` | a construct outside this engine's common core (the fence signal — e.g. out-of-subset CEL) | `buildModel` |
| `condition_error` | a CEL condition could not be evaluated: a missing/invalid parameter, a type error, or division by zero | `check`/`list*` over conditioned tuples |
| `internal` | an unmapped engine failure — should trend to zero; report it (see `SECURITY.md`) | any |

A **missing CEL parameter is a `condition_error`, not a silent `deny`** — fail-closed *and* observable.

## Examples

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { buildModel, createEngine } from '@zanzibar-ts/core';
import { condition, defineModel } from '@zanzibar-ts/core/model';

// --- reads: errors are VALUES -------------------------------------------------------------------

// A string-typed engine (via buildModel) so we can pass deliberately malformed requests.
const built = buildModel({
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
  ],
});
if (!built.ok) throw new Error(built.error.message);
const engine = createEngine(built.value);

// a normal deny is a decision, not an error:
assertEquals(
  await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
  { ok: true, value: false },
);

// a malformed object ref (no `type:id`) is rejected → `validation`:
assertEquals(
  await engine.check({ object: 'no-colon', relation: 'viewer', subject: 'user:anne' }),
  { ok: false, error: 'validation' },
);

// --- writes: a malformed tuple THROWS (it does not return a Result) -----------------------------
let threw = false;
try {
  await engine.write([{ object: 'bad-ref', relation: 'viewer', subject: 'user:anne' }]);
} catch {
  threw = true; // an EvalError (category `invalid_tuple`) — surfaced eagerly, not as a Result
}
assertEquals(threw, true);

// --- max_depth_exceeded: resolution hit the depth cap -------------------------------------------
const deep = createEngine(
  defineModel((t) => ({
    user: t.type(),
    document: t.type({ a: t.from('b'), b: t.from('c'), c: t.assign('user') }),
  })),
  { maxDepth: 1 },
);
assertEquals(
  await deep.check({ object: 'document:x', relation: 'a', subject: 'user:anne' }),
  { ok: false, error: 'max_depth_exceeded' },
);

// --- condition_error: a required CEL parameter was not supplied ---------------------------------
const abac = createEngine(
  defineModel((t) => ({
    user: t.type(),
    document: t.type({ viewer: t.assign(t.with('user', 'unexpired')) }),
  }), {
    conditions: { unexpired: condition('now < expiry', { now: 'timestamp', expiry: 'timestamp' }) },
  }),
);
await abac.write([{
  object: 'document:readme',
  relation: 'viewer',
  subject: 'user:anne',
  condition: { name: 'unexpired', context: { expiry: '2030-01-01T00:00:00Z' } },
}]);
// `now` omitted → condition_error (distinct from a deny):
assertEquals(
  await abac.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
  { ok: false, error: 'condition_error' },
);
```

## Handling pattern

Route on `ok`, then on the category. The categories are a closed set (`ERROR_CATEGORIES`), so an exhaustive
`switch` with a `never` default stays correct as the library evolves:

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';
import type { ErrorCategory } from '@zanzibar-ts/core';

const engine = createEngine(defineModel((t) => ({
  user: t.type(),
  document: t.type({ viewer: t.assign('user') }),
})));

function httpStatusFor(error: ErrorCategory): number {
  switch (error) {
    case 'condition_error':
      return 422; // the request was well-formed but a condition param was missing/invalid
    case 'validation':
    case 'invalid_tuple':
      return 400; // the caller sent something malformed
    case 'max_depth_exceeded':
    case 'cycle_detected':
    case 'unsupported':
    case 'type_not_found':
    case 'relation_not_found':
      return 422; // the model/query can't be evaluated as asked
    case 'internal':
      return 500; // an engine bug — report it
    default: {
      const _exhaustive: never = error;
      return _exhaustive;
    }
  }
}

const decision = await engine.check({
  object: 'document:readme',
  relation: 'viewer',
  subject: 'user:anne',
});
if (decision.ok) {
  assertEquals(decision.value, false); // allow / deny
} else {
  httpStatusFor(decision.error); // map the failure category
}
```

The `httpStatusFor` mapping above is **illustrative** — your edge layer chooses its own policy. Note that the
bundled Cloudflare Worker (see the [deploy guide](../deploy/cloudflare-workers.md)) takes a simpler line: it
returns **`422`** for *every* read-error category (it does not distinguish `validation` as `400`), reserving
`400` for a request whose `query` isn't a `{object,relation,subject}` triple at all.

See also: [caveats & ABAC](../concepts/caveats-abac.md) for `condition_error`, and the
[limits & gotchas](../concepts/limits-and-gotchas.md) page for what each fence means in practice.
