// The tuple storage contract (CHECKLIST §3.3). Async by design so the same interface backs the
// in-memory store now and a Cloudflare D1 store later (docs/07-engine-api) — the in-memory impl just
// resolves immediately. The evaluator reads through this contract; it never reaches into the impl.

import type { ObjectRef, Subject, Tuple } from '@/tuple/types.ts';

/** An `object#relation` coordinate — the forward key the evaluator resolves `this` against. */
export interface ObjectRelation {
  readonly object: ObjectRef;
  readonly relation: string;
}

export interface TupleStore {
  write(tuples: readonly Tuple[]): Promise<void>;
  delete(tuples: readonly Tuple[]): Promise<void>;

  /** Forward index: subjects directly stored at `object#relation` (drives `this` / check). */
  subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]>;

  /** Reverse index: every `object#relation` where `subject` appears (drives listObjects). */
  objectRelationsFor(subject: Subject): Promise<readonly ObjectRelation[]>;

  /** Objects of `type` that appear in any tuple — the listObjects candidate set (docs/05 §2). */
  objectsOfType(type: string): Promise<readonly ObjectRef[]>;

  /** Distinct DIRECT subjects of `type` appearing in any tuple — the listUsers candidate set (§14, docs/12).
   * The subject-side mirror of {@link objectsOfType}; only `kind: 'direct'` subjects (usersets/wildcards are
   * out of listUsers' v1 scope). */
  directSubjectsOfType(type: string): Promise<readonly Subject[]>;

  reset(): Promise<void>;
}
