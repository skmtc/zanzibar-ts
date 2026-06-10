// §9.6 — concurrency / linearizability (docs/08 §4.3, blind spot B3). The existing "concurrent checks ==
// sequential" edge test uses Promise.all over a synchronous in-memory store, so nothing really interleaves.
// This uses fast-check's `fc.scheduler()` with a store decorator that DEFERS every read/write until the
// scheduler picks it — forcing genuine, adversarial interleavings of store operations ACROSS concurrent
// engine calls. Two properties: (1) concurrent CHECKS stay isolated (the per-query memo must not leak —
// the core B3 claim), and (2) a check concurrent with a write is LINEARIZABLE (its result equals the
// pre-write or post-write value, never a torn in-between). This is the prerequisite signal for the async
// D1 store. Offline.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';
import type { ObjectRelation, TupleStore } from '#store/types.ts';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { MemoryStore } from '#store/memory.ts';
import { createEngine, type TupleInput } from '#engine.ts';

// A store whose every async op is gated through the scheduler: the real read/write happens only when the
// scheduler releases the task, so the scheduler's chosen order IS the linearization of store operations.
class ScheduledStore implements TupleStore {
  readonly #inner: MemoryStore;
  readonly #s: fc.Scheduler;
  constructor(inner: MemoryStore, s: fc.Scheduler) {
    this.#inner = inner;
    this.#s = s;
  }
  async write(t: readonly Tuple[]): Promise<void> {
    await this.#s.schedule(Promise.resolve(), 'write'); // effect deferred until the scheduler releases it
    await this.#inner.write(t);
  }
  async delete(t: readonly Tuple[]): Promise<void> {
    await this.#s.schedule(Promise.resolve(), 'delete');
    await this.#inner.delete(t);
  }
  async subjectsFor(o: ObjectRef, r: string): Promise<readonly Subject[]> {
    await this.#s.schedule(Promise.resolve(), 'subjectsFor');
    return this.#inner.subjectsFor(o, r);
  }
  async conditionFor(o: ObjectRef, r: string, s: Subject): Promise<TupleCondition | undefined> {
    await this.#s.schedule(Promise.resolve(), 'conditionFor');
    return this.#inner.conditionFor(o, r, s);
  }
  async objectRelationsFor(s: Subject): Promise<readonly ObjectRelation[]> {
    await this.#s.schedule(Promise.resolve(), 'objectRelationsFor');
    return this.#inner.objectRelationsFor(s);
  }
  async objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    await this.#s.schedule(Promise.resolve(), 'objectsOfType');
    return this.#inner.objectsOfType(type);
  }
  async directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    await this.#s.schedule(Promise.resolve(), 'directSubjectsOfType');
    return this.#inner.directSubjectsOfType(type);
  }
  reset(): Promise<void> {
    return this.#inner.reset();
  }
}

const MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: {
        relations: {
          member: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'folder',
      relations: { viewer: { this: {} } },
      metadata: {
        relations: {
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        editor: { this: {} },
        viewer: {
          union: {
            child: [
              { this: {} },
              { computedUserset: { relation: 'editor' } },
              {
                tupleToUserset: {
                  tupleset: { relation: 'parent' },
                  computedUserset: { relation: 'viewer' },
                },
              },
            ],
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'folder' }] },
          editor: { directly_related_user_types: [{ type: 'user' }] },
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const built = buildModel(MODEL);
if (!built.ok) throw new Error(built.error.message);
const MODEL_IR = built.value;

const BASE_TUPLES: readonly TupleInput[] = [
  { object: 'group:g0', relation: 'member', subject: 'user:u0' },
  { object: 'group:g1', relation: 'member', subject: 'group:g0#member' },
  { object: 'folder:f0', relation: 'viewer', subject: 'group:g1#member' },
  { object: 'document:d0', relation: 'parent', subject: 'folder:f0' },
  { object: 'document:d0', relation: 'editor', subject: 'user:u1' },
];

const QUERIES = [
  { object: 'document:d0', relation: 'viewer', subject: 'user:u0' }, // via group→folder→arrow
  { object: 'document:d0', relation: 'viewer', subject: 'user:u1' }, // via editor
  { object: 'document:d0', relation: 'viewer', subject: 'user:u2' }, // none
  { object: 'folder:f0', relation: 'viewer', subject: 'user:u0' },
  { object: 'group:g1', relation: 'member', subject: 'user:u0' },
] as const;

async function sequentialResults(tuples: readonly TupleInput[]): Promise<boolean[]> {
  const store = new MemoryStore();
  const engine = createEngine(MODEL_IR, { store });
  await engine.write(tuples);
  const out: boolean[] = [];
  for (const q of QUERIES) {
    const r = await engine.check(q);
    assert(r.ok);
    out.push(r.value);
  }
  return out;
}

/** Pre-load `tuples` into a fresh inner store (via a plain engine that parses them), ready to be wrapped. */
async function loadedStore(tuples: readonly TupleInput[]): Promise<MemoryStore> {
  const store = new MemoryStore();
  await createEngine(MODEL_IR, { store }).write(tuples);
  return store;
}

test('§9.6 concurrent checks stay isolated under adversarial scheduler interleavings', async () => {
  const expected = await sequentialResults(BASE_TUPLES);
  await fc.assert(
    fc.asyncProperty(fc.scheduler(), async (s) => {
      const store = await loadedStore(BASE_TUPLES);
      const engine = createEngine(MODEL_IR, { store: new ScheduledStore(store, s) });
      // Launch every check concurrently; their store reads now interleave in scheduler-chosen order.
      // `waitFor` drains scheduled tasks (incl. cascading reads) until all checks settle.
      const inFlight = QUERIES.map((q) => engine.check(q));
      const results = await s.waitFor(Promise.all(inFlight));
      results.forEach((r, i) => {
        assert(r.ok);
        assertEquals(
          r.value,
          expected[i],
          `check[${i}] diverged from sequential under interleaving`,
        );
      });
    }),
    { numRuns: 250 },
  );
});

test('§9.6 a check concurrent with a write is LINEARIZABLE (pre- or post-, never torn)', async () => {
  const before = await sequentialResults(BASE_TUPLES);
  const WRITE: TupleInput = { object: 'document:d0', relation: 'editor', subject: 'user:u2' };
  const after = await sequentialResults([...BASE_TUPLES, WRITE]); // u2 becomes a viewer via editor

  await fc.assert(
    fc.asyncProperty(fc.scheduler(), async (s) => {
      const store = await loadedStore(BASE_TUPLES);
      const engine = createEngine(MODEL_IR, { store: new ScheduledStore(store, s) });
      const check = engine.check(QUERIES[2]); // document:d0#viewer@user:u2 — flips false→true on the write
      const write = engine.write([WRITE]);
      const [r] = await s.waitFor(Promise.all([check, write]));
      assert(r.ok);
      // Linearizable: u2-viewer is the pre-write value (false) or the post-write value (true) — never torn.
      assert(
        r.value === before[2] || r.value === after[2],
        `torn read: got ${r.value}, expected ∈ {${before[2]}, ${after[2]}}`,
      );
    }),
    { numRuns: 250 },
  );
});
