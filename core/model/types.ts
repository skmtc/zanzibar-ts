// The engine's internal normalized model IR (matrix §1). One OpenFGA relation name carries BOTH a
// storable part (`assignableTypes`) and a computed part (`rewrite`) on a single canonical name —
// the SpiceDB relation/permission split is reconstructed internally, never surfaced here.
//
// Built from OpenFGA JSON by `@/model/build.ts`. Consumed by the store (assignable check) and the
// evaluator (rewrite resolution).

/** The storable side of a relation — what kinds of subject may be directly assigned (matrix §1). */
export type TypeRestriction =
  | { readonly kind: 'type'; readonly type: string } // [user]
  | { readonly kind: 'userset'; readonly type: string; readonly relation: string } // [group#member]
  | { readonly kind: 'wildcard'; readonly type: string }; // [user:*]

/** The computed side of a relation — how membership is derived (matrix §1). */
export type RewriteExpr =
  | { readonly kind: 'this' } // resolve assignableTypes tuples directly
  | { readonly kind: 'computed'; readonly relation: string } // follow another relation, same object
  | { // the arrow (C9+, Phase 4)
    readonly kind: 'tupleToUserset';
    readonly tupleset: string;
    readonly computedRelation: string;
  }
  | { readonly kind: 'union'; readonly children: readonly RewriteExpr[] }
  | { readonly kind: 'intersection'; readonly children: readonly RewriteExpr[] }
  | { readonly kind: 'exclusion'; readonly base: RewriteExpr; readonly subtract: RewriteExpr };

export interface RelationDef {
  readonly name: string;
  /** Non-empty ⇒ storable, and `rewrite` includes `this`. Empty ⇒ purely computed (no tuple writes). */
  readonly assignableTypes: readonly TypeRestriction[];
  readonly rewrite: RewriteExpr;
}

export interface TypeDef {
  readonly type: string;
  readonly relations: ReadonlyMap<string, RelationDef>;
}

export interface Model {
  readonly types: ReadonlyMap<string, TypeDef>;
}
