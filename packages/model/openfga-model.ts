// OpenFGA JSON authorization model (schema 1.1) — the canonical model form, shared by `@zanzibar-ts/core`
// (which consumes it, 01-strategy.md §7) and `@zanzibar-ts/conformance` (whose IR carries it). Lives in the
// neutral `@zanzibar-ts/model` package so the engine and the oracle harness share one structural vocabulary
// WITHOUT the engine depending on conformance (the honest-oracle boundary — only the ours-driver
// bridges `core → conformance`). This mirrors OpenFGA's JSON shape faithfully; it is NOT the internal
// normalized IR (that is `{ assignableTypes, rewrite }`, matrix §1, modelled in `@zanzibar-ts/core` model layer).
//
// OpenFGA's userset rewrite is an UNTAGGED union — each variant is distinguished by which single key
// is present, not by a discriminant field. Narrowing is done with `in` guards / ts-pattern at use sites.

/** A reference in `directly_related_user_types` — the storable/assignable side of a relation. */
export interface OpenFgaRelationReference {
  /** The referenced object type (e.g. `user`, `group`). */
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
  /** The `this` marker (an empty object) selecting directly-assigned tuples. */
  readonly this: Record<string, never>;
}

/** `computedUserset` — follow another relation on the same object. */
export interface OpenFgaComputedUserset {
  /** The relation (and optional object) to follow on the same object. */
  readonly computedUserset: {
    readonly relation: string;
    readonly object?: string;
  };
}

/** `tupleToUserset` — the arrow (C9+); resolve `computedUserset.relation` on objects reached via `tupleset`. */
export interface OpenFgaTupleToUserset {
  /** The arrow: resolve `computedUserset.relation` on objects reached via `tupleset.relation`. */
  readonly tupleToUserset: {
    readonly tupleset: { readonly relation: string };
    readonly computedUserset: { readonly relation: string };
  };
}

/** `union` — membership is the OR of its child rewrites. */
export interface OpenFgaUnion {
  /** The child rewrites combined by union. */
  readonly union: { readonly child: readonly OpenFgaUserset[] };
}

/** `intersection` — membership is the AND of its child rewrites. */
export interface OpenFgaIntersection {
  /** The child rewrites combined by intersection. */
  readonly intersection: { readonly child: readonly OpenFgaUserset[] };
}

/** `difference` — membership is `base` minus `subtract` (exclusion). */
export interface OpenFgaDifference {
  /** The base set and the set subtracted from it. */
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

/** Per-relation metadata: the relation's assignable (`directly_related_user_types`) references. */
export interface OpenFgaRelationMetadata {
  /** The storable/assignable subject references for this relation. */
  readonly directly_related_user_types?: readonly OpenFgaRelationReference[];
}

/** A type's metadata: per-relation metadata keyed by relation name. */
export interface OpenFgaTypeMetadata {
  /** Relation metadata, keyed by relation name. */
  readonly relations?: Readonly<Record<string, OpenFgaRelationMetadata>>;
}

/** An OpenFGA type definition: its `type` name, relation rewrites, and assignable-type metadata. */
export interface OpenFgaTypeDefinition {
  /** The object-type name. */
  readonly type: string;
  /** The relation rewrites, keyed by relation name. */
  readonly relations?: Readonly<Record<string, OpenFgaUserset>>;
  /** Assignable-type metadata for the relations. */
  readonly metadata?: OpenFgaTypeMetadata;
}

/** A condition parameter's declared type (`§15`). `type_name` is `TYPE_NAME_INT`, …; container types carry
 * `generic_types` (e.g. `TYPE_NAME_LIST` of `TYPE_NAME_STRING`). Modelled faithfully even though the engine's
 * in-scope CEL subset only admits the scalar types (docs/13); out-of-subset types are rejected at `buildModel`. */
export interface OpenFgaConditionParamType {
  /** The CEL type name, e.g. `TYPE_NAME_INT`, `TYPE_NAME_LIST`. */
  readonly type_name: string;
  /** Element types for container types (e.g. a `TYPE_NAME_LIST` of `TYPE_NAME_STRING`). */
  readonly generic_types?: readonly OpenFgaConditionParamType[];
}

/** A `conditions` entry (CEL, `§15`): a named boolean expression over typed `parameters`. */
export interface OpenFgaCondition {
  /** The condition's name, referenced by conditioned relation references. */
  readonly name: string;
  /** The raw CEL boolean expression. */
  readonly expression: string;
  /** The condition's typed parameters, keyed by parameter name. */
  readonly parameters?: Readonly<Record<string, OpenFgaConditionParamType>>;
}

/** A complete OpenFGA JSON authorization model (schema 1.1) — the input to `buildModel`. */
export interface OpenFgaJsonModel {
  /** The model schema version (always `1.1`). */
  readonly schema_version: '1.1';
  /** The object-type definitions. */
  readonly type_definitions: readonly OpenFgaTypeDefinition[];
  /** Declared conditions (§15), keyed by name; absent for an unconditioned model. */
  readonly conditions?: Readonly<Record<string, OpenFgaCondition>>;
}
