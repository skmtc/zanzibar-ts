// The tuple storage contract (CHECKLIST §3.3). Async by design so the same interface backs the
// in-memory store now and a Cloudflare D1 store later (docs/07-engine-api) — the in-memory impl just
// resolves immediately. The evaluator reads through this contract; it never reaches into the impl.

import type { ObjectRef, Subject, Tuple, TupleCondition } from '@/tuple/types.ts';

/** An `object#relation` coordinate — the forward key the evaluator resolves `this` against. */
export interface ObjectRelation {
  /** The object side of the coordinate. */
  readonly object: ObjectRef;
  /** The relation side of the coordinate. */
  readonly relation: string;
}

/** The async tuple storage contract the evaluator reads through; backed in-memory now, D1 later. */
export interface TupleStore {
  /** Idempotently store the given tuples. */
  write(tuples: readonly Tuple[]): Promise<void>;
  /** Remove the given tuples (no-op for any that are absent). */
  delete(tuples: readonly Tuple[]): Promise<void>;

  /** Forward index: subjects directly stored at `object#relation` (drives `this` / check). */
  subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]>;

  /** The condition (§15) on the tuple `object#relation@subject`, or `undefined` if it has none / no such tuple.
   * Kept separate from {@link subjectsFor} so the common (unconditioned) read path is unchanged; the evaluator
   * (15.5) only calls this when the model marks the matched restriction `with` a condition. */
  conditionFor(
    object: ObjectRef,
    relation: string,
    subject: Subject,
  ): Promise<TupleCondition | undefined>;

  /** Reverse index: every `object#relation` where `subject` appears (drives listObjects). */
  objectRelationsFor(subject: Subject): Promise<readonly ObjectRelation[]>;

  /** Objects of `type` that appear in any tuple — the listObjects candidate set (docs/05 §2). */
  objectsOfType(type: string): Promise<readonly ObjectRef[]>;

  /** Distinct DIRECT subjects of `type` appearing in any tuple — the listUsers candidate set (§14, docs/12).
   * The subject-side mirror of {@link objectsOfType}; only `kind: 'direct'` subjects (usersets/wildcards are
   * out of listUsers' v1 scope). */
  directSubjectsOfType(type: string): Promise<readonly Subject[]>;

  /** Drop all stored tuples and derived indexes. */
  reset(): Promise<void>;
}
