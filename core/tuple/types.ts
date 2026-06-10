// Structured tuple + subject types for the engine (CHECKLIST §3.1). Core carries its OWN parser and
// types — it does NOT import conformance's `subject.ts` (honest-oracle separation; the engine and the
// oracle must parse independently so a shared bug can't hide a divergence).
//
// Canonical wire/string form of a tuple is `object#relation@subject` (docs/03 §3 note), e.g.
// `document:1#viewer@group:eng#member`. Structured fields are the in-memory form the store/evaluator use.

/** A concrete object reference `<type>:<id>` (never a wildcard or userset). */
export interface ObjectRef {
  /** The object's namespace/type, e.g. `document`. */
  readonly type: string;
  /** The object's id within its type. */
  readonly id: string;
}

/**
 * A subject (OpenFGA's "user" side of a tuple), in one of three forms (docs/03 §3):
 *   `<type>:<id>`             → direct
 *   `<type>:<id>#<relation>`  → userset (subject-relation, C4)
 *   `<type>:*`                → typed public wildcard
 */
export type Subject =
  | { readonly kind: 'direct'; readonly type: string; readonly id: string }
  | {
      readonly kind: 'userset';
      readonly type: string;
      readonly id: string;
      readonly relation: string;
    }
  | { readonly kind: 'wildcard'; readonly type: string };

/** A condition attached to a tuple (§15, docs/13): the named condition that must hold for the grant, plus an
 * optional partial `context` baked at write time (merged under the request context at evaluation). The
 * condition is a VALUE on the tuple, not part of its identity — the tuple key stays `(object, relation, subject)`. */
export interface TupleCondition {
  /** The named condition that must hold for the grant. */
  readonly name: string;
  /** Partial context baked at write time, merged under the request context at evaluation. */
  readonly context?: Readonly<Record<string, unknown>>;
}

/** A relationship tuple in structured form: `object#relation@subject`, optionally `with` a condition (§15). */
export interface Tuple {
  /** The object the relationship is on. */
  readonly object: ObjectRef;
  /** The relation name linking object to subject. */
  readonly relation: string;
  /** The subject granted the relation. */
  readonly subject: Subject;
  /** Optional condition (§15) gating the grant. */
  readonly condition?: TupleCondition;
}
