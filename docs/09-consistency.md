# Consistency / zookies (Phase 11)

The engine resolves `check` against whatever tuples the store returns. With a single in-process
`MemoryStore` that is always "now". The moment the store is **D1 with read replicas**, a read can land
on a replica that has not yet seen a recent write — the classic Zanzibar **"new enemy" problem**: Alice
removes Bob from a document, then shares it with a competitor; if the competitor's `check` reads a stale
replica that still has Bob's (now-revoked) grant, the engine can leak access a completed write should
have prevented.

Zanzibar's answer is the **zookie** (SpiceDB: **zedtoken**): an opaque **consistency token** returned by
a write. A later read presented with that token is guaranteed to observe **at least** the writes up to
it. The token is a lower bound on freshness, not an exact snapshot.

**In our setting the D1 Session bookmark IS the zedtoken.** Cloudflare D1 read-replication
[Sessions](https://developers.cloudflare.com/d1/best-practices/read-replication/) take a starting
**bookmark** and guarantee sequentially-consistent, at-least-as-fresh-as-the-bookmark reads;
`getBookmark()` returns a bookmark advanced past every query in the session. That is exactly a zedtoken's
contract — so Phase 11 is mostly *plumbing D1's existing guarantee through the engine API*, not inventing
a consistency protocol.

---

## Token type

```ts
type ConsistencyToken = string; // opaque to callers — a D1 bookmark, or an in-memory monotonic stamp
```

Opaque by contract: callers round-trip it (write → token → later read) and never parse it. Backed by a
D1 bookmark in production; by a monotonic write stamp for the always-fresh in-memory store (so the
offline tests can exercise the round-trip and the monotonicity law with no D1).

## Modes (SpiceDB's `Consistency` is the north-star)

```ts
type Consistency =
  | { mode: 'minimize-latency' }                       // read any replica — fastest, may be stale
  | { mode: 'at-least-as-fresh'; token: ConsistencyToken } // ≥ the writes the token covers
  | { mode: 'full-consistency' };                      // read the primary — strongest
```

Each maps onto a D1 Session constraint:

| our mode             | SpiceDB                  | D1 `withSession(...)`     | freshness                          |
| -------------------- | ------------------------ | ------------------------- | ---------------------------------- |
| `minimize-latency`   | `minimize_latency`       | `'first-unconstrained'`   | any replica (default)              |
| `at-least-as-fresh`  | `at_least_as_fresh(zed)` | `<bookmark>` (= token)    | ≥ the token's writes               |
| `full-consistency`   | `fully_consistent`       | `'first-primary'`         | the primary, fully current         |

A read with **no** `consistency` argument defaults to `minimize-latency` — the cheap path, the same
behaviour callers get today (the in-memory store is always fresh, so the default is free there).

**Deliberate non-goal:** SpiceDB's fourth mode, `at_exact_snapshot(zed)`, is **not** supported. A D1
bookmark is a *lower* bound (at-least-as-fresh), not a pinned snapshot — D1 offers no exact-snapshot read
— so pinning an exact revision is outside what the substrate can honour. Documented here so its absence
is a decision, not an oversight.

## API surface (additive)

`write` / `delete` return the post-write token; the read methods accept an optional consistency. Both are
backward-compatible supersets — existing callers ignore the new return value and omit the new argument.

```ts
interface Engine {
  write(tuples): Promise<ConsistencyToken>;   // was Promise<void>
  delete(tuples): Promise<ConsistencyToken>;  // was Promise<void>
  check(req, consistency?): Promise<Outcome<boolean>>;
  expand(req, consistency?): Promise<Outcome<ExpandTree>>;
  listObjects(req, consistency?): Promise<Outcome<readonly string[]>>;
}
```

## The guarantee

> **Monotonic read:** a read at `at-least-as-fresh(t)` observes every write whose returned token is `t`
> or older. An *older* token still sees *newer* data (the token is a floor, not a ceiling).

This is precisely what closes the new-enemy scenario: the revoking write returns `t`; the competitor's
`check` presented with `t` (or any newer token) cannot read a replica that predates the revocation.

## Implementation seam

The async `TupleStore` contract is the seam — the same one that made D1 additive in Phase 10. Two small
additions, **both optional capabilities layered over `TupleStore`, so `MemoryStore`, the contract suite,
and the store differential are untouched**:

- **`SessionStore`** (`core/store/session.ts`) — a `TupleStore` that can open a read/write **session** at
  a `Consistency` and report a post-op **bookmark**:

  ```ts
  interface StoreSession { readonly store: TupleStore; bookmark(): Promise<ConsistencyToken> }
  interface SessionStore extends TupleStore { session(c: Consistency): StoreSession }
  ```

- **`FreshSessionStore`** — wraps any plain `TupleStore` (e.g. `MemoryStore`) to satisfy `SessionStore`
  with always-fresh semantics: a single process is fully consistent, so every read sees every write
  regardless of token; the token is just a monotonic write stamp. `createEngine` wraps a non-session
  store in this, so the engine codepath is uniform.

The engine, per top-level operation, opens a session at the requested consistency, runs the op through
`session.store` (reads still go through the per-request `RequestCache` from §10.5 — it now wraps the
*session's* store), and — for writes — returns `session.bookmark()`. For `D1Store` the session is a real
D1 Session (`db.withSession(constraint | bookmark)` → `getBookmark()`); for `FreshSessionStore` it is a
no-op session over the same in-memory data with a stamp counter.

`D1Store` becomes a `SessionStore` (§11.3): the structural `D1Database` binding gains
`withSession(constraintOrBookmark?)` returning a `D1DatabaseSession` (the same `prepare`/`batch` plus
`getBookmark()`) — matching Cloudflare's real shape, so the production binding satisfies it and the
`node:sqlite` shim adds a trivial always-fresh session (monotonic-stamp bookmark).

## Worker API (§11.5)

`POST /write` returns `{ ok, written, token }`; `POST /check` (and `/list`) accept an optional
`consistency` (`{ mode, token? }`) alongside `query` and thread it into the engine. `d1-smoke.test.mjs`
gains a case: the bookmark returned by `/write`, passed to `/check`, observes the write through real
workerd D1.
