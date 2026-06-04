// Structured tuple + subject types for the engine (CHECKLIST §3.1). Core carries its OWN parser and
// types — it does NOT import conformance's `subject.ts` (honest-oracle separation; the engine and the
// oracle must parse independently so a shared bug can't hide a divergence).
//
// Canonical wire/string form of a tuple is `object#relation@subject` (docs/03 §3 note), e.g.
// `document:1#viewer@group:eng#member`. Structured fields are the in-memory form the store/evaluator use.

/** A concrete object reference `<type>:<id>` (never a wildcard or userset). */
export interface ObjectRef {
  readonly type: string;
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

/** A relationship tuple in structured form: `object#relation@subject`. */
export interface Tuple {
  readonly object: ObjectRef;
  readonly relation: string;
  readonly subject: Subject;
}
