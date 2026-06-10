# Recipe: protect an HTTP route

**Goal:** put a `check` in front of a route handler — the first thing most apps do with an
authorization engine. The shape below is framework-agnostic (a plain `Request → Response` function,
as in a Cloudflare Worker, Bun, or Deno); in Hono/Express the same five lines live in a middleware
or at the top of the handler.

The key discipline is mapping the three outcomes of a [`Result`](../reference/errors.md) to three
different HTTP behaviours — **allow** (serve it), **deny** (403), and **couldn't decide** (5xx +
log) — and never collapsing the third into a silent deny:

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const engine = createEngine(
  defineModel((t) => ({
    user: t.type(),
    document: t.type({ viewer: t.assign('user') }),
  })),
);

await engine.write([{ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }]);

// Your auth layer resolves WHO is calling. The header here is a stand-in — in a real app, derive
// the user id from a VERIFIED session or JWT, never from a client-supplied header.
function subjectFrom(request: Request): `user:${string}` | null {
  const user = request.headers.get('x-user');
  return user === null ? null : `user:${user}`;
}

// GET /docs/:id — authentication, then authorization, then the resource.
async function getDocument(request: Request, docId: string): Promise<Response> {
  const subject = subjectFrom(request);
  if (subject === null) return new Response('unauthenticated', { status: 401 });

  const decision = await engine.check({ object: `document:${docId}`, relation: 'viewer', subject });

  // "couldn't decide" is an operational fault — surface it (and log/alert), NEVER treat it as allow:
  if (!decision.ok) return new Response('authorization unavailable', { status: 500 });

  // a deny is a decision — the caller is known, just not permitted:
  if (!decision.value) return new Response('forbidden', { status: 403 });

  return new Response('# The readme'); // ...fetch and serve the real resource
}

// anne holds the viewer grant → 200:
const ok = new Request('https://app.example/docs/readme', { headers: { 'x-user': 'anne' } });
assertEquals((await getDocument(ok, 'readme')).status, 200);

// bob has no grant → 403, a decision (the engine answered "no"):
const denied = new Request('https://app.example/docs/readme', { headers: { 'x-user': 'bob' } });
assertEquals((await getDocument(denied, 'readme')).status, 403);

// no identity at all → 401, before authorization is even asked:
assertEquals((await getDocument(new Request('https://app.example/docs/readme'), 'readme')).status, 401);
```

## Notes

- **401 vs 403 vs 5xx.** Unauthenticated (no subject) is `401`; an explicit deny is `403`; a
  `Result` error (`condition_error`, `max_depth_exceeded`, …) is an operational `5xx` you log —
  see the [error reference](../reference/errors.md) for a finer-grained category → status mapping.
- **In a middleware framework** the same shape applies — e.g. Hono:
  `app.get('/docs/:id', async (c) => { const decision = await engine.check(...); ... })`, or a
  reusable `requirePermission(relation)` middleware that derives the object from route params.
- **Index routes:** for "list everything the caller can see", don't loop `check` over candidates —
  ask [`listObjects`](../../../README.md#listing--the-reverse-questions) once and query your
  database by the returned ids.
- **After a grant/revoke**, carry the write's
  [consistency token](../concepts/consistency.md) into the next read so the user immediately sees
  the effect on a replicated store.
- **Conditioned models:** pass per-request values (e.g. `now`) via `context` — the
  [time-bound access recipe](./time-bound-access.md) shows the full loop, including the
  `condition_error` you'd map to a 5xx above.
