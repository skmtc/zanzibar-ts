// §9.13 — fault injection (docs/08 §4.5, T3 / D1 groundwork). When the store fails mid-resolution (a D1
// timeout, a dropped connection), the engine must FAIL CLOSED: it may throw or deny, but it must NEVER
// return a false `allow`. A store failure only REMOVES data, so a grant can never be fabricated by a fault —
// this test pins that invariant by injecting read failures and asserting the result is never more permissive
// than the fault-free answer. (Converting store errors into a clean error OUTCOME rather than a throw is a
// D1-era enhancement; today the engine rethrows, which is still fail-closed.) Offline.

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';
import type { ObjectRelation, TupleStore } from '#store/types.ts';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { MemoryStore } from '#store/memory.ts';
import { createEngine, type TupleInput } from '#engine.ts';

class StoreFault extends Error {
  constructor() {
    super('injected store fault');
    this.name = 'StoreFault';
  }
}

/** Wraps a store and throws on the read whose index matches `failAt` — simulating a single transient read
 * failure at an arbitrary point in the resolution. */
class FaultStore implements TupleStore {
  #reads = 0;
  constructor(
    private readonly inner: MemoryStore,
    private readonly failAt: number,
  ) {}
  write(t: readonly Tuple[]): Promise<void> {
    return this.inner.write(t);
  }
  delete(t: readonly Tuple[]): Promise<void> {
    return this.inner.delete(t);
  }
  subjectsFor(o: ObjectRef, r: string): Promise<readonly Subject[]> {
    if (this.#reads++ === this.failAt) return Promise.reject(new StoreFault());
    return this.inner.subjectsFor(o, r);
  }
  conditionFor(o: ObjectRef, r: string, s: Subject): Promise<TupleCondition | undefined> {
    return this.inner.conditionFor(o, r, s);
  }
  objectRelationsFor(s: Subject): Promise<readonly ObjectRelation[]> {
    return this.inner.objectRelationsFor(s);
  }
  objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    return this.inner.objectsOfType(type);
  }
  directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    return this.inner.directSubjectsOfType(type);
  }
  reset(): Promise<void> {
    return this.inner.reset();
  }
}

const MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: { relations: { member: { directly_related_user_types: [{ type: 'user' }] } } },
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
        viewer: {
          union: {
            child: [
              { this: {} },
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
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const TUPLES: readonly TupleInput[] = [
  { object: 'group:g0', relation: 'member', subject: 'user:u0' },
  { object: 'folder:f0', relation: 'viewer', subject: 'group:g0#member' },
  { object: 'document:d0', relation: 'parent', subject: 'folder:f0' }, // u0 a viewer via group→folder→arrow
  { object: 'document:d0', relation: 'viewer', subject: 'user:u1' }, // u1 a direct viewer
];

const built = buildModel(MODEL);
if (!built.ok) throw new Error(built.error.message);
const MODEL_IR = built.value;

const QUERIES = [
  { object: 'document:d0', relation: 'viewer', subject: 'user:u0' }, // true (indirect)
  { object: 'document:d0', relation: 'viewer', subject: 'user:u1' }, // true (direct)
  { object: 'document:d0', relation: 'viewer', subject: 'user:u2' }, // false
] as const;

async function trueAnswers(): Promise<boolean[]> {
  const store = new MemoryStore();
  const engine = createEngine(MODEL_IR, { store });
  await engine.write(TUPLES);
  const out: boolean[] = [];
  for (const q of QUERIES) {
    const r = await engine.check(q);
    assert(r.ok);
    out.push(r.value);
  }
  return out;
}

test('§9.13 a store fault never produces a false ALLOW (fail-closed)', async () => {
  const truth = await trueAnswers();
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 8 }), // fail the Nth store read
      fc.nat({ max: QUERIES.length - 1 }),
      async (failAt, qi) => {
        const inner = new MemoryStore();
        await createEngine(MODEL_IR, { store: inner }).write(TUPLES);
        const engine = createEngine(MODEL_IR, { store: new FaultStore(inner, failAt) });
        let faulted: boolean | 'threw';
        try {
          const r = await engine.check(QUERIES[qi]!);
          faulted = r.ok ? r.value : 'threw'; // an error outcome is also fail-closed
        } catch {
          faulted = 'threw'; // the engine rethrows store errors — fail-closed, no answer
        }
        // The CRITICAL invariant: a fault may deny or throw, but if it ALLOWS, the true answer is also allow.
        if (faulted === true) {
          assert(truth[qi] === true, `FALSE ALLOW under fault: query ${qi} is really ${truth[qi]}`);
        }
      },
    ),
    { numRuns: 300 },
  );
});

test('§9.13 with NO fault, results are exactly the true answers (control)', async () => {
  const truth = await trueAnswers();
  const inner = new MemoryStore();
  await createEngine(MODEL_IR, { store: inner }).write(TUPLES);
  const engine = createEngine(MODEL_IR, { store: new FaultStore(inner, 999) }); // fault never fires
  for (let i = 0; i < QUERIES.length; i++) {
    const r = await engine.check(QUERIES[i]!);
    assert(r.ok && r.value === truth[i]);
  }
});
