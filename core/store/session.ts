// Consistency / zookies (CHECKLIST §11, docs/09-consistency). A `ConsistencyToken` is an opaque freshness
// floor returned by a write — Zanzibar's zookie / SpiceDB's zedtoken; in our setting a D1 Session bookmark
// (or, for the always-fresh in-memory store, a monotonic write stamp). A later read presented with a token
// is guaranteed to observe AT LEAST the writes up to it (a lower bound, not an exact snapshot).
//
// `SessionStore` is an OPTIONAL capability layered over `TupleStore`: a store that can open a read/write
// session at a requested consistency and report the post-op bookmark. Keeping it separate means
// `MemoryStore`, the contract suite, and the store differential are untouched — `createEngine` wraps a plain
// store in `FreshSessionStore` so the engine's session codepath is uniform regardless of backend.

import type { TupleStore } from '@/store/types.ts';

/** Opaque consistency token — round-tripped by callers, never parsed. A D1 bookmark or an in-memory stamp. */
export type ConsistencyToken = string;

/** Requested read freshness (SpiceDB's `Consistency` is the north-star; docs/09 maps each to a D1 Session). */
export type Consistency =
  | { readonly mode: 'minimize-latency' }
  | { readonly mode: 'at-least-as-fresh'; readonly token: ConsistencyToken }
  | { readonly mode: 'full-consistency' };

/** A store scoped to one operation at a chosen consistency: reads/writes go through `store`; `bookmark()`
 * reports a token at-least-as-fresh as every write done within it. */
export interface StoreSession {
  readonly store: TupleStore;
  bookmark(): Promise<ConsistencyToken>;
}

/** A `TupleStore` that supports D1-style consistency sessions. Optional — detect via {@link isSessionStore}. */
export interface SessionStore extends TupleStore {
  session(consistency: Consistency): StoreSession;
}

export function isSessionStore(store: TupleStore): store is SessionStore {
  return typeof Reflect.get(store, 'session') === 'function';
}

// `FreshSessionStore` — gives any plain `TupleStore` (e.g. `MemoryStore`) always-fresh `SessionStore`
// semantics. A single process is fully consistent: every read sees every write regardless of the requested
// mode or token, so the consistency argument is honoured trivially. The token is a monotonic write stamp,
// which still satisfies the round-trip + monotonicity laws (an older token sees newer data; a write's token
// reflects that write). It delegates the data methods to the inner store so behaviour is otherwise identical.
export class FreshSessionStore implements SessionStore {
  readonly #inner: TupleStore;
  #stamp = 0;

  constructor(inner: TupleStore) {
    this.#inner = inner;
  }

  write(tuples: Parameters<TupleStore['write']>[0]): Promise<void> {
    this.#stamp++;
    return this.#inner.write(tuples);
  }

  delete(tuples: Parameters<TupleStore['delete']>[0]): Promise<void> {
    this.#stamp++;
    return this.#inner.delete(tuples);
  }

  subjectsFor(
    ...args: Parameters<TupleStore['subjectsFor']>
  ): ReturnType<TupleStore['subjectsFor']> {
    return this.#inner.subjectsFor(...args);
  }

  conditionFor(
    ...args: Parameters<TupleStore['conditionFor']>
  ): ReturnType<TupleStore['conditionFor']> {
    return this.#inner.conditionFor(...args);
  }

  objectRelationsFor(
    ...args: Parameters<TupleStore['objectRelationsFor']>
  ): ReturnType<TupleStore['objectRelationsFor']> {
    return this.#inner.objectRelationsFor(...args);
  }

  objectsOfType(
    ...args: Parameters<TupleStore['objectsOfType']>
  ): ReturnType<TupleStore['objectsOfType']> {
    return this.#inner.objectsOfType(...args);
  }

  directSubjectsOfType(
    ...args: Parameters<TupleStore['directSubjectsOfType']>
  ): ReturnType<TupleStore['directSubjectsOfType']> {
    return this.#inner.directSubjectsOfType(...args);
  }

  reset(): Promise<void> {
    this.#stamp = 0;
    return this.#inner.reset();
  }

  // Always-fresh: reads through `this` (delegating to the inner store) observe every write, so the requested
  // consistency needs no enforcement. `store: this` ensures a write done within the session bumps the stamp
  // that `bookmark()` then reports.
  session(_consistency: Consistency): StoreSession {
    return { store: this, bookmark: () => Promise.resolve(String(this.#stamp)) };
  }
}
