# Concept: the consistency model

Authorization data changes — you grant access, then immediately check it. On a single in-memory store that is
trivially consistent. On a distributed, replicated store (Cloudflare D1), a read might hit a replica that
hasn't yet seen your write. This page explains how `@zanzibar-ts/core` lets you choose, per read, how fresh the data
must be — without forcing every check to pay for strong consistency.

## The problem: "new enemy" and stale reads

Zanzibar named the failure modes. If a check can see an *old* version of the graph, two bugs appear:

- **Stale allow / stale deny.** You revoke Anne's access, then a check on a lagging replica still says allow.
- **The "new enemy" problem.** You remove Bob from a document *and* add a sensitive comment. If a check sees
  the new comment but the old ACL, Bob (just removed) is briefly an "enemy" who can still read it.

The fix is a way to pin a read to "at least as fresh as a specific earlier change" — cheaply, without globally
serializing everything.

## Tokens: a freshness floor

Every `write` returns an opaque **`ConsistencyToken`**. It is Zanzibar's *zookie* (SpiceDB's *zedtoken*): a
marker meaning "the graph at least this fresh." You round-trip it back into a later read; you never parse it.

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const engine = createEngine(defineModel((t) => ({
  user: t.type(),
  document: t.type({ viewer: t.assign('user') }),
})));

// a write returns a token covering it
const token = await engine.write([
  { object: 'document:readme', relation: 'viewer', subject: 'user:anne' },
]);

// a read pinned to that token is guaranteed to observe the write
assertEquals(
  await engine.check(
    { object: 'document:readme', relation: 'viewer', subject: 'user:anne' },
    { mode: 'at-least-as-fresh', token },
  ),
  { ok: true, value: true },
);
```

In your app the token lives wherever the write's effect is recorded — a session, a cookie, the row you just
created — and travels with the follow-up request that must see it.

## The three read modes

Every read (`check`, `listObjects`, `listUsers`, `expand`) takes an optional `Consistency` as its last
argument:

| Mode | Meaning | Cost | Use when |
| --- | --- | --- | --- |
| `{ mode: 'minimize-latency' }` | any replica; fastest (the **default**) | lowest | reads where slight staleness is acceptable |
| `{ mode: 'at-least-as-fresh', token }` | at least as fresh as `token` | pay only to catch up to your write | read-your-writes; avoiding the new-enemy bug |
| `{ mode: 'full-consistency' }` | the latest committed state | highest | a security-critical revoke check |

The default is `minimize-latency`: most checks don't need to see a specific recent write, so they shouldn't
pay for it. You opt into freshness exactly where correctness needs it — typically by carrying the token from
the write that just happened.

## How it maps to storage

The seam is the store, not the evaluator — **the engine's evaluation logic is identical regardless of
consistency.**

- **In-memory store:** always fully consistent (every read sees every write), so all three modes are honored
  trivially; the token is a monotonic write stamp. The laws still hold — an older token sees newer data, and a
  write's token reflects that write.
- **D1 store:** the token *is* a D1 [Session] bookmark. `minimize-latency` reads with no constraint,
  `at-least-as-fresh` opens the session at your bookmark, and `full-consistency` pins to the primary. D1's
  read-replication and bookmarks do the actual work; `@zanzibar-ts/core` just maps the mode onto them.

[Session]: https://developers.cloudflare.com/d1/best-practices/read-replication/

## A deliberate non-goal: snapshot reads

A token is a freshness **floor** ("no older than this"), not a pinned **snapshot** ("exactly this version").
There is no "read the graph as it was at token X" mode — a D1 bookmark expresses a lower bound, not a frozen
point-in-time. This matches the security need (don't act on stale ACLs) without promising time-travel reads the
backend can't cheaply provide.

## Practical guidance

- **Default reads stay fast.** Leave the consistency argument off unless a read must see a specific write.
- **Carry the token across the write→read boundary** that the user perceives as one action (grant access, then
  render the now-accessible thing).
- **Use `full-consistency` for revokes** and other "must not be stale" security checks where you don't have a
  token but must see the latest state.
