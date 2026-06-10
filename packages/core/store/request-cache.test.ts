// §10.5 — the per-request read cache. Two things to prove: (1) it's TRANSPARENT (same reads as the inner
// store; write/delete pass through and invalidate), and (2) it actually DEDUPES — the point of the
// optimization. A `CountingStore` records every inner `subjectsFor` so we can assert a coordinate is read
// from the underlying store AT MOST ONCE per request, including the headline case: `listObjects` resolving a
// shared userset (`group:eng#member`) once across ALL candidates instead of once per candidate.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';
import { serializeObjectRef, subjectsEqual } from '#tuple/tuple.ts';
import type { ObjectRelation, TupleStore } from '#store/types.ts';
import { MemoryStore } from '#store/memory.ts';
import { RequestCache } from '#store/request-cache.ts';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';

const doc = (id: string): ObjectRef => ({ type: 'document', id });
const user = (id: string): Subject => ({ kind: 'direct', type: 'user', id });
const tuple = (object: ObjectRef, relation: string, subject: Subject): Tuple => ({
  object,
  relation,
  subject,
});
const hasSubject = (subjects: readonly Subject[], s: Subject): boolean =>
  subjects.some((x) => subjectsEqual(x, s));

/** Wraps a store, recording the coordinate of every `subjectsFor` so reads can be counted per key. */
class CountingStore implements TupleStore {
  readonly subjectsForKeys: string[] = [];
  readonly #inner: TupleStore;
  constructor(inner: TupleStore) {
    this.#inner = inner;
  }
  subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]> {
    this.subjectsForKeys.push(`${serializeObjectRef(object)}#${relation}`);
    return this.#inner.subjectsFor(object, relation);
  }
  conditionFor(o: ObjectRef, r: string, s: Subject): Promise<TupleCondition | undefined> {
    return this.#inner.conditionFor(o, r, s);
  }
  objectRelationsFor(subject: Subject): Promise<readonly ObjectRelation[]> {
    return this.#inner.objectRelationsFor(subject);
  }
  objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    return this.#inner.objectsOfType(type);
  }
  directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    return this.#inner.directSubjectsOfType(type);
  }
  write(tuples: readonly Tuple[]): Promise<void> {
    return this.#inner.write(tuples);
  }
  delete(tuples: readonly Tuple[]): Promise<void> {
    return this.#inner.delete(tuples);
  }
  reset(): Promise<void> {
    return this.#inner.reset();
  }
  countFor(key: string): number {
    return this.subjectsForKeys.filter((k) => k === key).length;
  }
}

test('§10.5 RequestCache reads a coordinate from the inner store at most once', async () => {
  const inner = new MemoryStore();
  await inner.write([tuple(doc('1'), 'viewer', user('anne'))]);
  const counting = new CountingStore(inner);
  const cache = new RequestCache(counting);
  const reads = await Promise.all([
    cache.subjectsFor(doc('1'), 'viewer'),
    cache.subjectsFor(doc('1'), 'viewer'),
    cache.subjectsFor(doc('1'), 'viewer'),
  ]);
  assertEquals(
    counting.countFor('document:1#viewer'),
    1,
    '3 cache reads (concurrent) → 1 inner read',
  );
  for (const r of reads) assert(hasSubject(r, user('anne')), 'cached value matches the store');
});

test('§10.5 RequestCache write/delete pass through and invalidate', async () => {
  const inner = new MemoryStore();
  const cache = new RequestCache(inner);
  assertEquals((await cache.subjectsFor(doc('1'), 'viewer')).length, 0); // caches the empty read
  await cache.write([tuple(doc('1'), 'viewer', user('anne'))]); // passes through + clears the cache
  assert(
    hasSubject(await cache.subjectsFor(doc('1'), 'viewer'), user('anne')),
    're-read sees the write',
  );
});

const SHARED_GROUP_MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: { relations: { member: { directly_related_user_types: [{ type: 'user' }] } } },
    },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: {
        relations: {
          viewer: { directly_related_user_types: [{ type: 'group', relation: 'member' }] },
        },
      },
    },
  ],
};

test('§10.5 listObjects reads a shared userset ONCE across all candidates (the D1 win)', async () => {
  const built = buildModel(SHARED_GROUP_MODEL);
  assert(built.ok);
  const counting = new CountingStore(new MemoryStore());
  const engine = createEngine(built.value, { store: counting });
  const docs = ['d0', 'd1', 'd2', 'd3', 'd4'];
  await engine.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    ...docs.map((d) => ({
      object: `document:${d}`,
      relation: 'viewer',
      subject: 'group:eng#member',
    })),
  ]);
  counting.subjectsForKeys.length = 0; // measure only the listObjects reads
  const r = await engine.listObjects({
    type: 'document',
    relation: 'viewer',
    subject: 'user:anne',
  });
  assert(r.ok && r.value.length === docs.length, 'every document is a viewer via the group');
  // Without the cache this would be read once PER candidate (5×); with it, exactly once for the whole request.
  assertEquals(
    counting.countFor('group:eng#member'),
    1,
    'the shared userset is resolved from the store once, not per-candidate',
  );
});
