// In-memory `TupleStore` (CHECKLIST §3.3). Forward index by `object#relation` (check) and reverse
// index by subject (listObjects), both keyed on canonical serialized strings so writes are idempotent
// and structurally-equal tuples collapse. No dependency on the model or evaluator.

import type { ObjectRef, Subject, Tuple, TupleCondition } from '@/tuple/types.ts';
import { serializeObjectRef, serializeSubject } from '@/tuple/tuple.ts';
import type { ObjectRelation, TupleStore } from '@/store/types.ts';

const objectRelationKey = (object: ObjectRef, relation: string): string =>
  `${serializeObjectRef(object)}#${relation}`;

export class MemoryStore implements TupleStore {
  // object#relation → (subject string → Subject). Inner map dedupes ⇒ idempotent writes.
  readonly #forward = new Map<string, Map<string, Subject>>();
  // subject string → (object#relation key → ObjectRelation).
  readonly #reverse = new Map<string, Map<string, ObjectRelation>>();
  // subject string → the DIRECT Subject (listUsers candidate index, §14). Tracked alongside #reverse and
  // retracted in lockstep with it, so a direct subject leaves exactly when its last tuple is deleted.
  readonly #directSubjects = new Map<string, Subject>();
  // object#relation → (subject string → the tuple's condition, §15). Set on the FIRST write of a coordinate
  // (first-wins, matching D1's INSERT OR IGNORE); cleared when the tuple is deleted.
  readonly #conditions = new Map<string, Map<string, TupleCondition>>();
  // object string → ObjectRef (listObjects candidate derivation).
  readonly #objects = new Map<string, ObjectRef>();
  // object string → count of live tuples in its OBJECT position, so the candidate index retracts on
  // delete (§9.1a) — without this `#objects` would grow unboundedly under delete churn.
  readonly #liveByObject = new Map<string, number>();

  write(tuples: readonly Tuple[]): Promise<void> {
    for (const tuple of tuples) {
      const orKey = objectRelationKey(tuple.object, tuple.relation);
      const subjKey = serializeSubject(tuple.subject);

      let subjects = this.#forward.get(orKey);
      if (subjects === undefined) {
        subjects = new Map();
        this.#forward.set(orKey, subjects);
      }
      const isNew = !subjects.has(subjKey);
      subjects.set(subjKey, tuple.subject);

      if (isNew && tuple.condition !== undefined) {
        let conds = this.#conditions.get(orKey);
        if (conds === undefined) {
          conds = new Map();
          this.#conditions.set(orKey, conds);
        }
        conds.set(subjKey, tuple.condition);
      }

      let coords = this.#reverse.get(subjKey);
      if (coords === undefined) {
        coords = new Map();
        this.#reverse.set(subjKey, coords);
      }
      coords.set(orKey, { object: tuple.object, relation: tuple.relation });
      if (tuple.subject.kind === 'direct') this.#directSubjects.set(subjKey, tuple.subject);

      if (isNew) {
        const objKey = serializeObjectRef(tuple.object);
        this.#liveByObject.set(objKey, (this.#liveByObject.get(objKey) ?? 0) + 1);
        this.#objects.set(objKey, tuple.object);
      }
    }
    return Promise.resolve();
  }

  delete(tuples: readonly Tuple[]): Promise<void> {
    for (const tuple of tuples) {
      const orKey = objectRelationKey(tuple.object, tuple.relation);
      const subjKey = serializeSubject(tuple.subject);
      const removed = this.#forward.get(orKey)?.delete(subjKey) ?? false;
      if (this.#forward.get(orKey)?.size === 0) this.#forward.delete(orKey);
      this.#conditions.get(orKey)?.delete(subjKey);
      if (this.#conditions.get(orKey)?.size === 0) this.#conditions.delete(orKey);
      this.#reverse.get(subjKey)?.delete(orKey);
      if (this.#reverse.get(subjKey)?.size === 0) {
        this.#reverse.delete(subjKey);
        this.#directSubjects.delete(subjKey); // last tuple on this subject retracted
      }

      if (removed) {
        const objKey = serializeObjectRef(tuple.object);
        const remaining = (this.#liveByObject.get(objKey) ?? 0) - 1;
        if (remaining <= 0) {
          this.#liveByObject.delete(objKey);
          this.#objects.delete(objKey); // last tuple on this object retracted — drop the candidate
        } else {
          this.#liveByObject.set(objKey, remaining);
        }
      }
    }
    return Promise.resolve();
  }

  subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]> {
    const subjects = this.#forward.get(objectRelationKey(object, relation));
    return Promise.resolve(subjects === undefined ? [] : [...subjects.values()]);
  }

  conditionFor(
    object: ObjectRef,
    relation: string,
    subject: Subject,
  ): Promise<TupleCondition | undefined> {
    const conds = this.#conditions.get(objectRelationKey(object, relation));
    return Promise.resolve(conds?.get(serializeSubject(subject)));
  }

  objectRelationsFor(subject: Subject): Promise<readonly ObjectRelation[]> {
    const coords = this.#reverse.get(serializeSubject(subject));
    return Promise.resolve(coords === undefined ? [] : [...coords.values()]);
  }

  objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    const out: ObjectRef[] = [];
    for (const object of this.#objects.values()) {
      if (object.type === type) out.push(object);
    }
    return Promise.resolve(out);
  }

  directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    const out: Subject[] = [];
    for (const subject of this.#directSubjects.values()) {
      if (subject.type === type) out.push(subject);
    }
    return Promise.resolve(out);
  }

  reset(): Promise<void> {
    this.#forward.clear();
    this.#reverse.clear();
    this.#objects.clear();
    this.#liveByObject.clear();
    this.#directSubjects.clear();
    this.#conditions.clear();
    return Promise.resolve();
  }
}
