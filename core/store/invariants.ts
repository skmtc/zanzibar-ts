// Store-index coherence invariant (CHECKLIST §9.1, docs/08 §4.6). The MemoryStore maintains THREE indexes:
// a forward index (`subjectsFor`), a reverse index (`objectRelationsFor`), and an object index
// (`objectsOfType`). The evaluator currently reads only the forward + object indexes, so a bug in the
// REVERSE index is otherwise invisible until a reverse-index listObjects lands (§9.4). This contract asserts
// all three stay coherent with a KNOWN tuple set, through the PUBLIC `TupleStore` interface only — so it
// validates any store (including a future D1 store) and adds NO production surface (it is test-support; not
// imported by `engine.ts`, so it never enters the Workers bundle).
//
// Forward + reverse are asserted EXACT (for the object#relations and subjects that appear in `expected`);
// the object index is asserted EXACT per type (it retracts on delete since §9.1a). Limitation: a fully-orphan
// tuple whose object AND subject both appear in NO expected tuple is not detected (acceptable — fixed-pool
// histories can't produce one without also touching a tracked object#relation or subject).

import type { ObjectRelation, TupleStore } from '@/store/types.ts';
import type { ObjectRef, Subject, Tuple } from '@/tuple/types.ts';
import { serializeObjectRef, serializeSubject } from '@/tuple/tuple.ts';

export class StoreInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreInvariantError';
  }
}

const orKeyOf = (or: ObjectRelation): string => `${serializeObjectRef(or.object)}#${or.relation}`;

function assertSameSet(got: ReadonlySet<string>, want: ReadonlySet<string>, label: string): void {
  for (const v of want) {
    if (!got.has(v)) throw new StoreInvariantError(`${label}: missing "${v}"`);
  }
  for (const v of got) {
    if (!want.has(v)) throw new StoreInvariantError(`${label}: unexpected "${v}"`);
  }
}

/** Throws {@link StoreInvariantError} if the store's indexes are not coherent with `expected`. */
export async function assertStoreCoherent(
  store: TupleStore,
  expected: readonly Tuple[],
): Promise<void> {
  const fwd = new Map<string, { object: ObjectRef; relation: string; subjects: Set<string> }>();
  const rev = new Map<string, { subject: Subject; ors: Set<string> }>();
  const objsByType = new Map<string, Set<string>>();

  for (const t of expected) {
    const orKey = `${serializeObjectRef(t.object)}#${t.relation}`;
    const sKey = serializeSubject(t.subject);
    const f = fwd.get(orKey) ?? { object: t.object, relation: t.relation, subjects: new Set() };
    f.subjects.add(sKey);
    fwd.set(orKey, f);
    const r = rev.get(sKey) ?? { subject: t.subject, ors: new Set() };
    r.ors.add(orKey);
    rev.set(sKey, r);
    const objs = objsByType.get(t.object.type) ?? new Set();
    objs.add(serializeObjectRef(t.object));
    objsByType.set(t.object.type, objs);
  }

  // Forward index — EXACT for every object#relation that appears in `expected`.
  for (const { object, relation, subjects } of fwd.values()) {
    const got = new Set((await store.subjectsFor(object, relation)).map(serializeSubject));
    assertSameSet(got, subjects, `forward subjectsFor ${serializeObjectRef(object)}#${relation}`);
  }

  // Reverse index — EXACT for every subject that appears in `expected`.
  for (const { subject, ors } of rev.values()) {
    const got = new Set((await store.objectRelationsFor(subject)).map(orKeyOf));
    assertSameSet(got, ors, `reverse objectRelationsFor ${serializeSubject(subject)}`);
  }

  // Object index — EXACT per type (retracts on delete since §9.1a). A type with NO live object must return
  // an empty candidate set; only types present in `expected` are checked here.
  for (const [type, objectKeys] of objsByType) {
    const got = new Set((await store.objectsOfType(type)).map(serializeObjectRef));
    assertSameSet(got, objectKeys, `object index (type ${type})`);
  }
}
