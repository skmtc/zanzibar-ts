// In-memory tuple store for the brute-force reference oracle (CHECKLIST §1.4).
// Deliberately simple — indexed by object#relation (for `this` resolution) and tracking the set of
// objects (for listObjects candidate derivation). No dependency on @zts/core.

import { parseObject } from '@/ir/subject.ts';
import type { SubjectString, Tuple } from '@/ir/types.ts';

const EMPTY: ReadonlySet<SubjectString> = new Set();

export class ReferenceStore {
  readonly #byObjectRelation = new Map<string, Set<SubjectString>>();
  readonly #objects = new Set<string>();

  write(tuple: Tuple): void {
    const key = `${tuple.object}#${tuple.relation}`;
    let subjects = this.#byObjectRelation.get(key);
    if (subjects === undefined) {
      subjects = new Set<SubjectString>();
      this.#byObjectRelation.set(key, subjects);
    }
    subjects.add(tuple.user); // Set ⇒ idempotent
    this.#objects.add(tuple.object);
  }

  subjectsFor(object: string, relation: string): ReadonlySet<SubjectString> {
    return this.#byObjectRelation.get(`${object}#${relation}`) ?? EMPTY;
  }

  /** Objects of `type` that appear in any tuple — the listObjects candidate set (docs/05 §2). */
  objectsOfType(type: string): readonly string[] {
    const out: string[] = [];
    for (const object of this.#objects) {
      const parsed = parseObject(object);
      if (parsed.ok && parsed.value.type === type) out.push(object);
    }
    return out;
  }

  reset(): void {
    this.#byObjectRelation.clear();
    this.#objects.clear();
  }
}
