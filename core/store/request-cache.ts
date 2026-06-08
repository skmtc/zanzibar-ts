// Per-request read cache (CHECKLIST §10.5) — a `TupleStore` decorator that memoizes reads for the lifetime
// of ONE evaluation (check / listObjects / expand). The motivation is D1: the evaluator does many sequential
// store reads, and `listObjects` runs a fresh resolution per candidate (`list-objects.ts` — fresh
// `QueryState` each), so a shared coordinate like `group:eng#member`, reachable from N candidates, is read N
// times. Against D1's per-query latency that is N round-trips; here it collapses to ONE. Correctness is free:
// a single check/listObjects is READ-ONLY, so the underlying store is stable for the cache's lifetime.
//
// Scoped per call (the engine wraps `ctx.store` fresh for each read), so it never spans a write — and it
// caches the in-flight PROMISE, so concurrent reads of the same coordinate dedupe rather than race (§9.6).
// `write`/`delete`/`reset` pass through and clear the cache (defensive — the engine never writes through it).

import type { ObjectRef, Subject, Tuple, TupleCondition } from '@/tuple/types.ts';
import { serializeObjectRef, serializeSubject } from '@/tuple/tuple.ts';
import type { ObjectRelation, TupleStore } from '@/store/types.ts';

export class RequestCache implements TupleStore {
  readonly #inner: TupleStore;
  readonly #subjects = new Map<string, Promise<readonly Subject[]>>();
  readonly #coords = new Map<string, Promise<readonly ObjectRelation[]>>();
  readonly #objects = new Map<string, Promise<readonly ObjectRef[]>>();
  readonly #directSubjects = new Map<string, Promise<readonly Subject[]>>();
  readonly #conditions = new Map<string, Promise<TupleCondition | undefined>>();

  constructor(inner: TupleStore) {
    this.#inner = inner;
  }

  subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]> {
    const key = `${serializeObjectRef(object)}#${relation}`;
    return memo(this.#subjects, key, () => this.#inner.subjectsFor(object, relation));
  }

  conditionFor(
    object: ObjectRef,
    relation: string,
    subject: Subject,
  ): Promise<TupleCondition | undefined> {
    const key = `${serializeObjectRef(object)}#${relation}@${serializeSubject(subject)}`;
    return memo(this.#conditions, key, () => this.#inner.conditionFor(object, relation, subject));
  }

  objectRelationsFor(subject: Subject): Promise<readonly ObjectRelation[]> {
    return memo(
      this.#coords,
      serializeSubject(subject),
      () => this.#inner.objectRelationsFor(subject),
    );
  }

  objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    return memo(this.#objects, type, () => this.#inner.objectsOfType(type));
  }

  directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    return memo(this.#directSubjects, type, () => this.#inner.directSubjectsOfType(type));
  }

  write(tuples: readonly Tuple[]): Promise<void> {
    this.#clear();
    return this.#inner.write(tuples);
  }

  delete(tuples: readonly Tuple[]): Promise<void> {
    this.#clear();
    return this.#inner.delete(tuples);
  }

  reset(): Promise<void> {
    this.#clear();
    return this.#inner.reset();
  }

  #clear(): void {
    this.#subjects.clear();
    this.#coords.clear();
    this.#objects.clear();
    this.#directSubjects.clear();
    this.#conditions.clear();
  }
}

function memo<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  compute: () => Promise<T>,
): Promise<T> {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const p = compute();
  cache.set(key, p);
  return p;
}
