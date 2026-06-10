// §9.1 — store-index coherence as a property + falsification. Random write/delete histories over a fixed
// tuple pool must leave the MemoryStore's forward/reverse/object indexes coherent with the live tuple set
// after EVERY step (`assertStoreCoherent`). The reverse index is the prize: the evaluator never reads it
// today, so this is the only systematic check that it stays consistent (it underpins §9.4). Falsification
// lanes prove the contract actually trips on a corrupted store.

import { test } from 'vitest';
import { assert, assertRejects } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';
import type { ObjectRelation, TupleStore } from '#store/types.ts';
import { serializeTuple } from '#tuple/tuple.ts';
import { MemoryStore } from '#store/memory.ts';
import { assertStoreCoherent, StoreInvariantError } from '#store/invariants.ts';

const obj = (type: string, id: string): ObjectRef => ({ type, id });
const direct = (type: string, id: string): Subject => ({ kind: 'direct', type, id });
const userset = (type: string, id: string, relation: string): Subject => ({
  kind: 'userset',
  type,
  id,
  relation,
});
const wildcard = (type: string): Subject => ({ kind: 'wildcard', type });
const T = (object: ObjectRef, relation: string, subject: Subject): Tuple => ({
  object,
  relation,
  subject,
});

// A pool spanning direct / userset / wildcard subjects across several object#relations.
const POOL: readonly Tuple[] = [
  T(obj('document', '1'), 'viewer', direct('user', 'u0')),
  T(obj('document', '1'), 'viewer', direct('user', 'u1')),
  T(obj('document', '1'), 'viewer', wildcard('user')),
  T(obj('document', '1'), 'viewer', userset('group', 'g0', 'member')),
  T(obj('document', '2'), 'viewer', direct('user', 'u0')),
  T(obj('document', '1'), 'editor', direct('user', 'u0')),
  T(obj('group', 'g0'), 'member', direct('user', 'u1')),
  T(obj('group', 'g0'), 'member', userset('group', 'g1', 'member')),
];

type Op = { readonly kind: 'write' | 'delete'; readonly tuple: Tuple };

const opArb: fc.Arbitrary<Op> = fc.record({
  kind: fc.constantFrom<'write' | 'delete'>('write', 'delete'),
  tuple: fc.constantFrom(...POOL),
});

test('§9.1 store stays coherent after every write/delete (forward + reverse + objects)', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { maxLength: 40 }), async (ops) => {
      const store = new MemoryStore();
      const shadow = new Map<string, Tuple>();
      for (const op of ops) {
        if (op.kind === 'write') {
          await store.write([op.tuple]);
          shadow.set(serializeTuple(op.tuple), op.tuple);
        } else {
          await store.delete([op.tuple]);
          shadow.delete(serializeTuple(op.tuple));
        }
        await assertStoreCoherent(store, [...shadow.values()]);
      }
    }),
    { numRuns: 300 },
  );
});

// ---- falsification: a corrupted store MUST trip the contract ------------------------------------

/** Drops the reverse index (returns nothing) — the bug §9.1 is designed to catch. */
class DropsReverseStore implements TupleStore {
  readonly #inner = new MemoryStore();
  write(tuples: readonly Tuple[]): Promise<void> {
    return this.#inner.write(tuples);
  }
  delete(tuples: readonly Tuple[]): Promise<void> {
    return this.#inner.delete(tuples);
  }
  subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]> {
    return this.#inner.subjectsFor(object, relation);
  }
  conditionFor(_o: ObjectRef, _r: string, _s: Subject): Promise<TupleCondition | undefined> {
    return this.#inner.conditionFor(_o, _r, _s);
  }
  objectRelationsFor(_subject: Subject): Promise<readonly ObjectRelation[]> {
    return Promise.resolve([]); // corrupted
  }
  objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    return this.#inner.objectsOfType(type);
  }
  directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    return this.#inner.directSubjectsOfType(type);
  }
  reset(): Promise<void> {
    return this.#inner.reset();
  }
}

/** Drops a subject from the forward index. */
class DropsForwardStore implements TupleStore {
  readonly #inner = new MemoryStore();
  write(tuples: readonly Tuple[]): Promise<void> {
    return this.#inner.write(tuples);
  }
  delete(tuples: readonly Tuple[]): Promise<void> {
    return this.#inner.delete(tuples);
  }
  async subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]> {
    const all = await this.#inner.subjectsFor(object, relation);
    return all.slice(1); // drop one — forward index under-reports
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
  reset(): Promise<void> {
    return this.#inner.reset();
  }
}

test('§9.1 falsification: a dropped REVERSE index is caught', async () => {
  const store = new DropsReverseStore();
  const t = POOL[0]!;
  await store.write([t]);
  await assertRejects(() => assertStoreCoherent(store, [t]), StoreInvariantError, 'reverse');
});

test('§9.1 falsification: a dropped FORWARD subject is caught', async () => {
  const store = new DropsForwardStore();
  const tuples = [POOL[0]!, POOL[1]!]; // same object#relation, two subjects
  await store.write(tuples);
  await assertRejects(() => assertStoreCoherent(store, tuples), StoreInvariantError, 'forward');
});

test('§9.1 control: a correct MemoryStore is coherent (no false positive)', async () => {
  const store = new MemoryStore();
  await store.write([...POOL]);
  await assertStoreCoherent(store, [...POOL]);
  await store.delete([POOL[0]!]);
  await assertStoreCoherent(store, POOL.slice(1));
  assert(true);
});

test('§9.1a: the object index RETRACTS when an object loses its last tuple', async () => {
  const store = new MemoryStore();
  const onlyTuple = T(obj('document', '9'), 'viewer', direct('user', 'z'));
  await store.write([onlyTuple]);
  assert((await store.objectsOfType('document')).some((o) => o.id === '9'));
  await store.delete([onlyTuple]);
  // Without the §9.1a fix `document:9` would linger forever; now the candidate set drops it.
  assert(!(await store.objectsOfType('document')).some((o) => o.id === '9'));
  // …and a re-add brings it back exactly once (count is not negative / double-counted).
  await store.write([onlyTuple, onlyTuple]);
  await store.delete([onlyTuple]);
  assert(!(await store.objectsOfType('document')).some((o) => o.id === '9'));
});
