// The engine's internal normalized model IR (matrix §1). One OpenFGA relation name carries BOTH a
// storable part (`assignableTypes`) and a computed part (`rewrite`) on a single canonical name —
// the SpiceDB relation/permission split is reconstructed internally, never surfaced here.
//
// Built from OpenFGA JSON by `@/model/build.ts`. Consumed by the store (assignable check) and the
// evaluator (rewrite resolution).

import type { CelAst } from '#eval/cel/ast.ts';

/** The storable side of a relation — what kinds of subject may be directly assigned (matrix §1). A `condition`
 * (§15) marks a `[<type> with <cond>]` restriction: a matching tuple grants only if the named condition holds. */
export type TypeRestriction =
  | { readonly kind: 'type'; readonly type: string; readonly condition?: string } // [user] / [user with c]
  | {
      // [group#member] / [group#member with c]
      readonly kind: 'userset';
      readonly type: string;
      readonly relation: string;
      readonly condition?: string;
    }
  | { readonly kind: 'wildcard'; readonly type: string; readonly condition?: string }; // [user:*] / with c

/** The computed side of a relation — how membership is derived (matrix §1). */
export type RewriteExpr =
  | { readonly kind: 'this' } // resolve assignableTypes tuples directly
  | { readonly kind: 'computed'; readonly relation: string } // follow another relation, same object
  | {
      // the arrow (C9+, Phase 4)
      readonly kind: 'tupleToUserset';
      readonly tupleset: string;
      readonly computedRelation: string;
    }
  | { readonly kind: 'union'; readonly children: readonly RewriteExpr[] }
  | { readonly kind: 'intersection'; readonly children: readonly RewriteExpr[] }
  | { readonly kind: 'exclusion'; readonly base: RewriteExpr; readonly subtract: RewriteExpr };

/** A normalized relation: its canonical `name`, storable `assignableTypes`, and computed `rewrite`. */
export interface RelationDef {
  /** The relation's canonical name (the single OpenFGA relation name). */
  readonly name: string;
  /** Non-empty ⇒ storable, and `rewrite` includes `this`. Empty ⇒ purely computed (no tuple writes). */
  readonly assignableTypes: readonly TypeRestriction[];
  /** How membership in this relation is derived. */
  readonly rewrite: RewriteExpr;
}

/** A normalized object type: its `type` name and its relations keyed by relation name. */
export interface TypeDef {
  /** The object-type name (e.g. `document`, `group`). */
  readonly type: string;
  /** The type's relations, keyed by relation name. */
  readonly relations: ReadonlyMap<string, RelationDef>;
}

/** The engine's in-scope CEL parameter types (the common-core subset, docs/13 §15). Out-of-scope types
 * (bytes / ipaddress / list / map / …) are rejected at `buildModel` — fail-closed, never mis-evaluated. */
export type CelType = 'int' | 'uint' | 'double' | 'bool' | 'string' | 'timestamp' | 'duration';

/** A lowered condition (§15): a named CEL boolean expression over typed parameters. The expression is parsed
 * ONCE at `buildModel` into `ast` (parse-once, eval-many); the evaluator (15.4) walks `ast` against a
 * per-request context. The raw `expression` source is retained for round-tripping / diagnostics. */
export interface ConditionDef {
  /** The condition's name, as referenced by `[<type> with <name>]` restrictions. */
  readonly name: string;
  /** The raw CEL source, retained for round-tripping / diagnostics. */
  readonly expression: string;
  /** The declared CEL parameters, keyed by parameter name. */
  readonly parameters: ReadonlyMap<string, CelType>;
  /** The expression parsed once at `buildModel`; the evaluator walks this per request. */
  readonly ast: CelAst;
}

/** The engine's fully-normalized model: object types and declared conditions, each keyed by name. */
export interface Model {
  /** The object types, keyed by type name. */
  readonly types: ReadonlyMap<string, TypeDef>;
  /** Declared conditions by name (§15); empty for an unconditioned model. */
  readonly conditions: ReadonlyMap<string, ConditionDef>;
}
