// D1Store ≡ MemoryStore (CHECKLIST §3.3 D1 step). The contract suite pins each store against fixed
// expectations; this pins them against EACH OTHER over random write/delete HISTORIES — the two
// implementations (in-memory maps vs SQLite) must be observationally identical through every query method,
// so the engine's behaviour is invariant under the swap. Reuses the §8.5 stateful philosophy at the store
// layer. Interleaved writes/deletes of the same tuples exercise the §9.1a object-index retraction parity
// (an object leaves `objectsOfType` exactly when its last tuple is deleted — in BOTH stores).

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';
import { serializeObjectRef, serializeSubject } from '#tuple/tuple.ts';
import type { ObjectRelation, TupleStore } from '#store/types.ts';
import { MemoryStore } from '#store/memory.ts';
import { D1Store } from '#store/d1.ts';
import { makeSqliteD1 } from '#store/d1-sqlite.ts';

const OBJECTS: readonly ObjectRef[] = [
  { type: 'document', id: 'd0' },
  { type: 'document', id: 'd1' },
  { type: 'folder', id: 'f0' },
  { type: 'group', id: 'g0' },
];
const RELATIONS = ['viewer', 'editor', 'member', 'parent'] as const;
const SUBJECTS: readonly Subject[] = [
  { kind: 'direct', type: 'user', id: 'u0' },
  { kind: 'direct', type: 'user', id: 'u1' },
  { kind: 'wildcard', type: 'user' },
  { kind: 'userset', type: 'group', id: 'g0', relation: 'member' },
];
const TYPES = ['document', 'folder', 'group', 'user'] as const;

// Conditions (§15) ride along so the differential exercises conditionFor parity + first-write-wins under
// random write/delete churn. The tuple KEY excludes the condition, so delete still matches by identity.
const CONDITIONS: readonly (TupleCondition | undefined)[] = [
  undefined,
  { name: 'c1' },
  { name: 'c2', context: { x: 1 } },
];
const arbTuple: fc.Arbitrary<Tuple> = fc.record({
  object: fc.constantFrom(...OBJECTS),
  relation: fc.constantFrom(...RELATIONS),
  subject: fc.constantFrom(...SUBJECTS),
  condition: fc.constantFrom(...CONDITIONS),
});
const arbOp = fc.record({ write: fc.boolean(), tuple: arbTuple });

const sortedSubjects = (subjects: readonly Subject[]): string[] =>
  subjects.map(serializeSubject).sort();
const sortedCoords = (coords: readonly ObjectRelation[]): string[] =>
  coords.map((c) => `${serializeObjectRef(c.object)}#${c.relation}`).sort();
const sortedObjects = (objects: readonly ObjectRef[]): string[] =>
  objects.map(serializeObjectRef).sort();

/** Assert two stores answer EVERY query method identically (as order-independent sets). */
async function assertObservationallyEqual(a: TupleStore, b: TupleStore): Promise<void> {
  for (const o of OBJECTS) {
    for (const r of RELATIONS) {
      assertEquals(
        sortedSubjects(await a.subjectsFor(o, r)),
        sortedSubjects(await b.subjectsFor(o, r)),
        `subjectsFor(${serializeObjectRef(o)}#${r})`,
      );
    }
  }
  for (const s of SUBJECTS) {
    assertEquals(
      sortedCoords(await a.objectRelationsFor(s)),
      sortedCoords(await b.objectRelationsFor(s)),
      `objectRelationsFor(${serializeSubject(s)})`,
    );
  }
  for (const o of OBJECTS) {
    for (const r of RELATIONS) {
      for (const s of SUBJECTS) {
        assertEquals(
          await a.conditionFor(o, r, s),
          await b.conditionFor(o, r, s),
          `conditionFor(${serializeObjectRef(o)}#${r}@${serializeSubject(s)})`,
        );
      }
    }
  }
  for (const t of TYPES) {
    assertEquals(
      sortedObjects(await a.objectsOfType(t)),
      sortedObjects(await b.objectsOfType(t)),
      `objectsOfType(${t})`,
    );
    assertEquals(
      sortedSubjects(await a.directSubjectsOfType(t)),
      sortedSubjects(await b.directSubjectsOfType(t)),
      `directSubjectsOfType(${t})`,
    );
  }
}

test('D1Store ≡ MemoryStore over random write/delete histories', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(arbOp, { maxLength: 40 }), async (ops) => {
      const mem = new MemoryStore();
      const d1 = new D1Store(makeSqliteD1());
      for (const op of ops) {
        if (op.write) {
          await mem.write([op.tuple]);
          await d1.write([op.tuple]);
        } else {
          await mem.delete([op.tuple]);
          await d1.delete([op.tuple]);
        }
      }
      await assertObservationallyEqual(mem, d1);
    }),
    { numRuns: 300 },
  );
});

test('D1Store ≡ MemoryStore: reset leaves both empty', async () => {
  const mem = new MemoryStore();
  const d1 = new D1Store(makeSqliteD1());
  const t: Tuple = { object: OBJECTS[0]!, relation: 'viewer', subject: SUBJECTS[0]! };
  await mem.write([t]);
  await d1.write([t]);
  await mem.reset();
  await d1.reset();
  await assertObservationallyEqual(mem, d1);
});
