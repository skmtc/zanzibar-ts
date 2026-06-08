// The typed model builder (CHECKLIST §16.2, docs/14-quickstart). `defineModel((t) => schema, { conditions })`
// lets a relationship model be authored in TypeScript — no hand-written OpenFGA JSON — and checked by `tsc`.
// It is a thin, dependency-free front for the existing pipeline: the toolkit builds an `OpenFgaJsonModel`
// internally and runs `buildModel`, so ALL current validation/correctness holds unchanged. An invalid model is
// a setup fault and THROWS at definition (with the named dangling-ref / rewrite error), unlike `buildModel`'s
// value-returning `Result` — a `defineModel` call sits at module top-level where a throw is the right contract.
//
// The returned `TypedModel<S>` carries the authored schema shape `S` as a phantom type so type-safe queries
// (§16.3) can later constrain `(type, relation, subject)` at compile time; at runtime it IS the validated
// `Model` and is accepted by `createEngine` directly.

import { match } from 'ts-pattern';
import type {
  OpenFgaCondition,
  OpenFgaJsonModel,
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '@zts/model/openfga-model';
import type { ErrorCategory } from '@zts/model/errors';
import { buildModel } from '@/model/build.ts';
import type { CelType, Model } from '@/model/types.ts';

// --- Toolkit output specs (opaque to callers — produced only by the `t` toolkit, never constructed by hand) ---

/** A directly-assignable reference: a type string (`'user'`, `'group#member'`, `'user:*'`) or, for a
 * conditioned grant, a {@link WithRef} from `t.with(...)`. */
export type AssignRef = string | WithRef;

/** A conditioned assignable reference (`[<type> with <condition>]`), produced by `t.with(type, condition)`. */
export interface WithRef {
  /** The type string being assigned (`'user'` / `'group#member'` / `'user:*'`). */
  readonly type: string;
  /** The name of the condition that must hold for a matching tuple to grant. */
  readonly condition: string;
}

/** The internal tagged rewrite node a {@link RelationSpec} wraps. */
type RelNode =
  | { readonly kind: 'assign'; readonly refs: readonly AssignRef[] }
  | { readonly kind: 'computed'; readonly relation: string }
  | { readonly kind: 'arrow'; readonly tupleset: string; readonly relation: string }
  | { readonly kind: 'union'; readonly children: readonly RelNode[] }
  | { readonly kind: 'intersection'; readonly children: readonly RelNode[] }
  | { readonly kind: 'exclusion'; readonly base: RelNode; readonly subtract: RelNode };

/** A relation's definition as produced by the toolkit (`t.assign`/`from`/`arrow`/`or`/`and`/`butNot`).
 * An opaque token — pass it as a relation value to `t.type({ ... })`; do not inspect or build it directly.
 * (The rewrite node it stands for is held in a module-private map, so the public type stays opaque.) */
export interface RelationSpec {
  /** Brand only — the actual rewrite node is held out-of-band (keyed by this token). */
  readonly kind: 'relation-spec';
}

/** The rewrite node behind each opaque {@link RelationSpec}, kept out of the public type to keep it opaque. */
const NODES = new WeakMap<RelationSpec, RelNode>();

/** Mint an opaque {@link RelationSpec} for a rewrite node. */
function rel(node: RelNode): RelationSpec {
  const spec: RelationSpec = { kind: 'relation-spec' };
  NODES.set(spec, node);
  return spec;
}

/** Recover the rewrite node behind a {@link RelationSpec} (always present for toolkit-minted specs). */
function nodeOf(spec: RelationSpec): RelNode {
  const node = NODES.get(spec);
  if (node === undefined) {
    throw new ModelDefinitionError(
      'validation',
      'a relation value was not produced by the toolkit',
    );
  }
  return node;
}

/** A type's relations, keyed by relation name. */
export type Relations = Readonly<Record<string, RelationSpec>>;

/** A type definition as produced by `t.type(...)`, carrying its relation names `R` for schema inference. */
export interface TypeSpec<R extends Relations = Relations> {
  /** The type's relations, keyed by relation name. */
  readonly relations: R;
}

/** A condition definition as produced by the {@link condition} helper. */
export interface ConditionSpec {
  /** The CEL boolean expression (the in-scope subset; docs/13 §15). */
  readonly expression: string;
  /** The condition's parameters, keyed by name, each a {@link CelType}. */
  readonly parameters: Readonly<Record<string, CelType>>;
}

/** The authored schema: object types keyed by type name (the callback's return value). */
export type Schema = Readonly<Record<string, TypeSpec>>;

// --- The toolkit ----------------------------------------------------------------------------------------

/** The authoring toolkit passed to the `defineModel` callback — the combinators that build a model.
 * `t.assign` is a directly-assignable relation (`this`), `t.from`/`t.arrow` are computed/tuple-to-userset,
 * `t.or`/`t.and`/`t.butNot` are union/intersection/exclusion; `t.with` adds an ABAC condition (declared via
 * the standalone {@link condition} helper in `defineModel`'s options). */
export interface Toolkit {
  /** Define an object type with no relations (e.g. a `user` principal type). */
  type(): TypeSpec<Record<string, never>>;
  /** Define an object type with the given relations. */
  type<R extends Relations>(relations: R): TypeSpec<R>;
  /** A directly-assignable relation (`[user]` / `[group#member]` / `[user:*]` / `[user with cond]`). */
  assign(...refs: readonly AssignRef[]): RelationSpec;
  /** Reuse another relation on the same object (OpenFGA's computed userset). */
  from(relation: string): RelationSpec;
  /** Follow `tupleset` to other objects and check `relation` there (the arrow / tuple-to-userset, C9+). */
  arrow(tupleset: string, relation: string): RelationSpec;
  /** Union — granted if any child grants. */
  or(...children: readonly RelationSpec[]): RelationSpec;
  /** Intersection — granted only if every child grants. */
  and(...children: readonly RelationSpec[]): RelationSpec;
  /** Exclusion — granted by `base` unless also granted by `subtract`. */
  butNot(base: RelationSpec, subtract: RelationSpec): RelationSpec;
  /** A conditioned assignable reference: `type` granted only while the named `condition` holds (§15).
   * Declare the condition itself in {@link DefineModelOptions.conditions} (via {@link condition}). */
  with(type: string, condition: string): WithRef;
}

/** {@link Toolkit.type} — return a {@link TypeSpec} for an empty type, or one carrying the given relations.
 * Split into overloads so the empty case infers `Record<string, never>` (no relations) without a cast. */
function defineType(): TypeSpec<Record<string, never>>;
function defineType<R extends Relations>(relations: R): TypeSpec<R>;
function defineType(relations?: Relations): TypeSpec<Relations> {
  return relations === undefined ? { relations: {} } : { relations };
}

const TOOLKIT: Toolkit = {
  type: defineType,
  assign: (...refs) => rel({ kind: 'assign', refs }),
  from: (relation) => rel({ kind: 'computed', relation }),
  arrow: (tupleset, relation) => rel({ kind: 'arrow', tupleset, relation }),
  or: (...children) => rel({ kind: 'union', children: children.map(nodeOf) }),
  and: (...children) => rel({ kind: 'intersection', children: children.map(nodeOf) }),
  butNot: (base, subtract) =>
    rel({ kind: 'exclusion', base: nodeOf(base), subtract: nodeOf(subtract) }),
  with: (type, condition) => ({ type, condition }),
};

/** Declare a named CEL condition over typed parameters, for {@link DefineModelOptions.conditions}.
 * A thin typed constructor (the result is just `{ expression, parameters }`); it pins each parameter to an
 * in-scope {@link CelType} so a bad type is a compile error.
 *
 * @param expression The CEL boolean expression (the in-scope subset; docs/13 §15).
 * @param parameters The expression's parameters, keyed by name, each a {@link CelType}.
 * @returns A {@link ConditionSpec} to place under a name in `defineModel`'s `conditions` option.
 */
export function condition(
  expression: string,
  parameters: Readonly<Record<string, CelType>>,
): ConditionSpec {
  return { expression, parameters };
}

// --- Lowering: toolkit specs → OpenFGA JSON (then `buildModel` does the real work) -----------------------

/** A directly-assignable reference parsed into its structured parts. */
interface ParsedRef {
  readonly type: string;
  readonly relation?: string;
  readonly wildcard?: boolean;
  readonly condition?: string;
}

/** Parse a reference string (`'user'` / `'group#member'` / `'user:*'`) into its structured parts. */
function parseRefString(s: string): ParsedRef {
  const hash = s.indexOf('#');
  if (hash !== -1) return { type: s.slice(0, hash), relation: s.slice(hash + 1) };
  const colon = s.indexOf(':');
  if (colon !== -1) {
    if (s.slice(colon + 1) !== '*') {
      throw new ModelDefinitionError('validation', `invalid assignable reference "${s}"`);
    }
    return { type: s.slice(0, colon), wildcard: true };
  }
  return { type: s };
}

/** Parse an {@link AssignRef} (string or {@link WithRef}) into a {@link ParsedRef}. */
function parseRef(ref: AssignRef): ParsedRef {
  return typeof ref === 'string'
    ? parseRefString(ref)
    : { ...parseRefString(ref.type), condition: ref.condition };
}

/** Build the `directly_related_user_types` entry for a parsed reference. */
function toRelationReference(ref: ParsedRef): OpenFgaRelationReference {
  const base = ref.wildcard === true
    ? { type: ref.type, wildcard: {} }
    : ref.relation !== undefined
    ? { type: ref.type, relation: ref.relation }
    : { type: ref.type };
  return ref.condition !== undefined ? { ...base, condition: ref.condition } : base;
}

/** Lower a toolkit rewrite node into the OpenFGA untagged userset. */
function toUserset(node: RelNode): OpenFgaUserset {
  return match(node)
    .with({ kind: 'assign' }, (): OpenFgaUserset => ({ this: {} }))
    .with(
      { kind: 'computed' },
      (n): OpenFgaUserset => ({ computedUserset: { relation: n.relation } }),
    )
    .with({ kind: 'arrow' }, (n): OpenFgaUserset => ({
      tupleToUserset: {
        tupleset: { relation: n.tupleset },
        computedUserset: { relation: n.relation },
      },
    }))
    .with(
      { kind: 'union' },
      (n): OpenFgaUserset => ({ union: { child: n.children.map(toUserset) } }),
    )
    .with(
      { kind: 'intersection' },
      (n): OpenFgaUserset => ({ intersection: { child: n.children.map(toUserset) } }),
    )
    .with({ kind: 'exclusion' }, (n): OpenFgaUserset => ({
      difference: { base: toUserset(n.base), subtract: toUserset(n.subtract) },
    }))
    .exhaustive();
}

/** Collect every assignable reference reachable in a rewrite node — the relation's
 * `directly_related_user_types` (only `assign` nodes contribute; computed/arrow do not). */
function collectRefs(node: RelNode): readonly OpenFgaRelationReference[] {
  return match(node)
    .with({ kind: 'assign' }, (n) => n.refs.map((r) => toRelationReference(parseRef(r))))
    .with({ kind: 'computed' }, () => [])
    .with({ kind: 'arrow' }, () => [])
    .with({ kind: 'union' }, (n) => n.children.flatMap(collectRefs))
    .with({ kind: 'intersection' }, (n) => n.children.flatMap(collectRefs))
    .with({ kind: 'exclusion' }, (n) => [...collectRefs(n.base), ...collectRefs(n.subtract)])
    .exhaustive();
}

/** Map an in-scope {@link CelType} to its OpenFGA `type_name` token (the inverse of `buildModel`'s map). */
function celTypeName(type: CelType): string {
  return match(type)
    .with('int', () => 'TYPE_NAME_INT')
    .with('uint', () => 'TYPE_NAME_UINT')
    .with('double', () => 'TYPE_NAME_DOUBLE')
    .with('bool', () => 'TYPE_NAME_BOOL')
    .with('string', () => 'TYPE_NAME_STRING')
    .with('timestamp', () => 'TYPE_NAME_TIMESTAMP')
    .with('duration', () => 'TYPE_NAME_DURATION')
    .exhaustive();
}

/** Assemble one OpenFGA type definition from an authored {@link TypeSpec}. */
function toTypeDefinition(type: string, spec: TypeSpec): OpenFgaTypeDefinition {
  const entries = Object.entries(spec.relations);
  if (entries.length === 0) return { type };
  const relations: Record<string, OpenFgaUserset> = {};
  const metadata: Record<
    string,
    { readonly directly_related_user_types: readonly OpenFgaRelationReference[] }
  > = {};
  for (const [name, spec] of entries) {
    const node = nodeOf(spec);
    relations[name] = toUserset(node);
    metadata[name] = { directly_related_user_types: collectRefs(node) };
  }
  return { type, relations, metadata: { relations: metadata } };
}

/** Assemble one OpenFGA condition from an authored {@link ConditionSpec}. */
function toCondition(name: string, spec: ConditionSpec): OpenFgaCondition {
  const parameters: Record<string, { readonly type_name: string }> = {};
  for (const [param, celType] of Object.entries(spec.parameters)) {
    parameters[param] = { type_name: celTypeName(celType) };
  }
  return { name, expression: spec.expression, parameters };
}

// --- Public surface -------------------------------------------------------------------------------------

/** Thrown by {@link defineModel} when the authored model is invalid (a setup fault). Carries the underlying
 * `buildModel` error {@link category} (e.g. `relation_not_found`, `validation`) for programmatic handling. */
export class ModelDefinitionError extends Error {
  /** The underlying error category from `buildModel`. */
  readonly category: ErrorCategory;
  /** Construct the error.
   * @param category The `buildModel` error category. @param message The human-readable rejection reason. */
  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.name = 'ModelDefinitionError';
    this.category = category;
  }
}

/** Options for {@link defineModel}. */
export interface DefineModelOptions {
  /** Named CEL conditions referenced by `t.with(type, condition)` (§15 ABAC). */
  readonly conditions?: Readonly<Record<string, ConditionSpec>>;
}

/** A validated {@link Model} that additionally carries its authored schema shape `S` as a phantom type, so
 * type-safe queries (§16.3) can constrain `(type, relation, subject)` at compile time. At runtime it is a
 * plain `Model` (plus an inert brand) and is accepted by `createEngine` directly — which then returns a
 * schema-typed engine instead of the string-typed one. */
export interface TypedModel<S extends Schema = Schema> extends Model {
  /** Phantom — never read at runtime; carries `S` for compile-time query typing. */
  readonly schema?: S;
  /** Inert brand: lets the typed `createEngine` overload select this over a plain {@link Model}. */
  readonly __typed: true;
}

/**
 * Author a relationship-authorization model in TypeScript and validate it eagerly.
 *
 * The `build` callback receives the {@link Toolkit} and returns a {@link Schema} (object types keyed by name).
 * The model is lowered to OpenFGA JSON and run through `buildModel`, so all existing validation holds; an
 * invalid model THROWS a {@link ModelDefinitionError} (a setup fault) naming the first rejection.
 *
 * @param build A callback `(t) => schema` that builds the object types from the toolkit combinators.
 * @param options Optional named CEL {@link DefineModelOptions.conditions} (§15 ABAC).
 * @returns A {@link TypedModel} carrying the inferred schema `S`; pass it straight to `createEngine`.
 * @throws {ModelDefinitionError} if the authored model is invalid (dangling reference, bad rewrite, …).
 *
 * @example
 * ```ts
 * import { assertEquals } from '@std/assert';
 * import { defineModel } from '@zts/core/model';
 * import { createEngine } from '@zts/core';
 *
 * const authz = defineModel((t) => ({
 *   user: t.type(),
 *   group: t.type({ member: t.assign('user', 'group#member') }),
 *   document: t.type({
 *     viewer: t.or(t.assign('user', 'group#member'), t.from('editor')),
 *     editor: t.assign('user'),
 *   }),
 * }));
 *
 * const engine = createEngine(authz);
 * await engine.write([
 *   { object: 'group:eng', relation: 'member', subject: 'user:anne' },
 *   { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
 * ]);
 * assertEquals(
 *   await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
 *   { ok: true, value: true },
 * );
 * ```
 */
export function defineModel<S extends Schema>(
  build: (t: Toolkit) => S,
  options: DefineModelOptions = {},
): TypedModel<S> {
  const schema = build(TOOLKIT);

  const typeDefinitions = Object.entries(schema).map(([type, spec]) =>
    toTypeDefinition(type, spec)
  );
  const conditionEntries = Object.entries(options.conditions ?? {});
  const conditions: Record<string, OpenFgaCondition> = {};
  for (const [name, spec] of conditionEntries) conditions[name] = toCondition(name, spec);

  const json: OpenFgaJsonModel = conditionEntries.length === 0
    ? { schema_version: '1.1', type_definitions: typeDefinitions }
    : { schema_version: '1.1', type_definitions: typeDefinitions, conditions };

  const built = buildModel(json);
  if (!built.ok) throw new ModelDefinitionError(built.error.category, built.error.message);
  return { ...built.value, __typed: true };
}
