// OpenFGA JSON authorization model (schema 1.1) — the canonical model form, shared by `@zts/core`
// (which consumes it, 01-strategy.md §7) and `@zts/conformance` (whose IR carries it). Lives in the
// neutral `@zts/model` package so the engine and the oracle harness share one structural vocabulary
// WITHOUT the engine depending on conformance (the honest-oracle boundary — only the ours-driver
// bridges `core → conformance`). This mirrors OpenFGA's JSON shape faithfully; it is NOT the internal
// normalized IR (that is `{ assignableTypes, rewrite }`, matrix §1, modelled in `@zts/core` model layer).
//
// OpenFGA's userset rewrite is an UNTAGGED union — each variant is distinguished by which single key
// is present, not by a discriminant field. Narrowing is done with `in` guards / ts-pattern at use sites.

/** A reference in `directly_related_user_types` — the storable/assignable side of a relation. */
export interface OpenFgaRelationReference {
  readonly type: string;
  /** Userset subject, e.g. `group#member` ⇒ `{ type: 'group', relation: 'member' }`. */
  readonly relation?: string;
  /** Typed public wildcard, e.g. `user:*` ⇒ `{ type: 'user', wildcard: {} }`. */
  readonly wildcard?: Record<string, never>;
  /** Conditioned relation reference — fenced in v1 (matrix §4). */
  readonly condition?: string;
}

/** `this` — resolve directly-assigned tuples (the storable part). */
export interface OpenFgaThis {
  readonly this: Record<string, never>;
}

/** `computedUserset` — follow another relation on the same object. */
export interface OpenFgaComputedUserset {
  readonly computedUserset: {
    readonly relation: string;
    readonly object?: string;
  };
}

/** `tupleToUserset` — the arrow (C9+); resolve `computedUserset.relation` on objects reached via `tupleset`. */
export interface OpenFgaTupleToUserset {
  readonly tupleToUserset: {
    readonly tupleset: { readonly relation: string };
    readonly computedUserset: { readonly relation: string };
  };
}

export interface OpenFgaUnion {
  readonly union: { readonly child: readonly OpenFgaUserset[] };
}

export interface OpenFgaIntersection {
  readonly intersection: { readonly child: readonly OpenFgaUserset[] };
}

export interface OpenFgaDifference {
  readonly difference: {
    readonly base: OpenFgaUserset;
    readonly subtract: OpenFgaUserset;
  };
}

/** A relation's rewrite expression in OpenFGA JSON form (untagged union). */
export type OpenFgaUserset =
  | OpenFgaThis
  | OpenFgaComputedUserset
  | OpenFgaTupleToUserset
  | OpenFgaUnion
  | OpenFgaIntersection
  | OpenFgaDifference;

export interface OpenFgaRelationMetadata {
  readonly directly_related_user_types?: readonly OpenFgaRelationReference[];
}

export interface OpenFgaTypeMetadata {
  readonly relations?: Readonly<Record<string, OpenFgaRelationMetadata>>;
}

export interface OpenFgaTypeDefinition {
  readonly type: string;
  readonly relations?: Readonly<Record<string, OpenFgaUserset>>;
  readonly metadata?: OpenFgaTypeMetadata;
}

/** A condition parameter's declared type (`§15`). `type_name` is `TYPE_NAME_INT`, …; container types carry
 * `generic_types` (e.g. `TYPE_NAME_LIST` of `TYPE_NAME_STRING`). Modelled faithfully even though the engine's
 * in-scope CEL subset only admits the scalar types (docs/13); out-of-subset types are rejected at `buildModel`. */
export interface OpenFgaConditionParamType {
  readonly type_name: string;
  readonly generic_types?: readonly OpenFgaConditionParamType[];
}

/** A `conditions` entry (CEL, `§15`): a named boolean expression over typed `parameters`. */
export interface OpenFgaCondition {
  readonly name: string;
  readonly expression: string;
  readonly parameters?: Readonly<Record<string, OpenFgaConditionParamType>>;
}

export interface OpenFgaJsonModel {
  readonly schema_version: '1.1';
  readonly type_definitions: readonly OpenFgaTypeDefinition[];
  readonly conditions?: Readonly<Record<string, OpenFgaCondition>>;
}
