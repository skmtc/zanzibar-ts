// Contextual-tuple overlay (§15.5, docs/13) — a read-only `TupleStore` decorator that adds a small set of
// EPHEMERAL tuples (supplied per request) on top of a base store, for the lifetime of one read. Contextual
// tuples participate in resolution exactly like stored tuples (including any condition they carry) but are
// never persisted. The engine only wraps in this when a request actually carries contextual tuples, so the
// common path keeps the bare store (zero overhead).
//
// The extra set is tiny (a handful of tuples), so reads scan it linearly and merge with the base; the §10.5
// RequestCache above this still collapses repeated coordinate reads. A contextual tuple takes precedence over
// a stored tuple with the same key for `conditionFor` (OpenFGA dedupes by key; the request-supplied edge wins).

import type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';
import { serializeObjectRef, serializeSubject, subjectsEqual } from '#tuple/tuple.ts';
import type { ObjectRelation, TupleStore } from '#store/types.ts';

const READ_ONLY = 'OverlayStore is read-only (contextual tuples are ephemeral)';

export class OverlayStore implements TupleStore {
  readonly #base: TupleStore;
  readonly #extra: readonly Tuple[];

  constructor(base: TupleStore, extra: readonly Tuple[]) {
    this.#base = base;
    this.#extra = extra;
  }

  async subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]> {
    const base = await this.#base.subjectsFor(object, relation);
    const extra = this.#extra
      .filter((t) => objectRefEqual(t.object, object) && t.relation === relation)
      .map((t) => t.subject);
    return dedupe([...base, ...extra], serializeSubject);
  }

  conditionFor(
    object: ObjectRef,
    relation: string,
    subject: Subject,
  ): Promise<TupleCondition | undefined> {
    const hit = this.#extra.find(
      (t) =>
        objectRefEqual(t.object, object) &&
        t.relation === relation &&
        subjectsEqual(t.subject, subject),
    );
    if (hit !== undefined) return Promise.resolve(hit.condition); // request-supplied edge wins
    return this.#base.conditionFor(object, relation, subject);
  }

  async objectRelationsFor(subject: Subject): Promise<readonly ObjectRelation[]> {
    const base = await this.#base.objectRelationsFor(subject);
    const extra = this.#extra
      .filter((t) => subjectsEqual(t.subject, subject))
      .map((t): ObjectRelation => ({ object: t.object, relation: t.relation }));
    return dedupe([...base, ...extra], (or) => `${serializeObjectRef(or.object)}#${or.relation}`);
  }

  async objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    const base = await this.#base.objectsOfType(type);
    const extra = this.#extra.filter((t) => t.object.type === type).map((t) => t.object);
    return dedupe([...base, ...extra], serializeObjectRef);
  }

  async directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    const base = await this.#base.directSubjectsOfType(type);
    const extra = this.#extra
      .filter((t) => t.subject.kind === 'direct' && t.subject.type === type)
      .map((t) => t.subject);
    return dedupe([...base, ...extra], serializeSubject);
  }

  write(): Promise<void> {
    throw new Error(READ_ONLY);
  }
  delete(): Promise<void> {
    throw new Error(READ_ONLY);
  }
  reset(): Promise<void> {
    throw new Error(READ_ONLY);
  }
}

function objectRefEqual(a: ObjectRef, b: ObjectRef): boolean {
  return a.type === b.type && a.id === b.id;
}

function dedupe<T>(items: readonly T[], key: (item: T) => string): readonly T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}
