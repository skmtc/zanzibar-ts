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
} from '@zanzibar-ts/model/openfga-model';
import type { ErrorCategory } from '@zanzibar-ts/model/errors';
import { buildModel } from '#model/build.ts';
import type { CelType, Model } from '#model/types.ts';

// --- Toolkit output specs (opaque to callers — produced only by the `t` toolkit, never constructed by hand) ---

/** A directly-assignable reference: a type string (`'user'`, `'group#member'`, `'user:*'`) or, for a
 * conditioned grant, a {@link WithRef} from `t.with(...)`. */
export type AssignRef = string | WithRef;

/** A conditioned assignable reference (`[<type> with <condition>]`), produced by `t.with(type, condition)`.
 * Carries its assignable type string `T` as a type parameter so §16.3 can constrain written subjects. */
export interface WithRef<T extends string = string> {
  /** The type string being assigned (`'user'` / `'group#member'` / `'user:*'`). */
  readonly type: T;
  /** The name of the condition that must hold for a matching tuple to grant. */
  readonly condition: string;
}

/** The directly-assignable ref string(s) of a toolkit ref — a type string as-is, or the `type` of a
 * {@link WithRef}. This is what a relation built from the ref accepts as a directly-written subject (§16.3). */
export type RefString<Ref extends AssignRef> =
  Ref extends WithRef<infer T> ? T : Ref extends string ? Ref : never;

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
 * (The rewrite node it stands for is held in a module-private map, so the public type stays opaque.)
 *
 * The type parameter `A` is a PHANTOM (never present at runtime): it carries the relation's
 * directly-assignable subject refs so §16.3 can type the subject of a written tuple per relation. */
export interface RelationSpec<A extends string = string> {
  /** Brand only — the actual rewrite node is held out-of-band (keyed by this token). */
  readonly kind: 'relation-spec';
  /** Phantom only (§16.3) — the directly-assignable subject refs; absent at runtime. */
  readonly __assignable?: A;
}

/** Extract the assignable-ref phantom `A` from a {@link RelationSpec} (`never` for a computed/arrow relation,
 * which accepts no directly-written subject). Distributes over a union of specs. */
export type AssignableOf<Spec extends RelationSpec> =
  Spec extends RelationSpec<infer A> ? A : never;

/** The rewrite node behind each opaque {@link RelationSpec}, kept out of the public type to keep it opaque. */
const NODES = new WeakMap<RelationSpec, RelNode>();

/** Mint an opaque {@link RelationSpec} for a rewrite node. The phantom `A` is supplied by the caller's
 * return-type context (the toolkit combinators); at runtime the token is the same regardless of `A`. */
function rel<A extends string = string>(node: RelNode): RelationSpec<A> {
  const spec: RelationSpec<A> = { kind: 'relation-spec' };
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
  /** A directly-assignable relation (`[user]` / `[group#member]` / `[user:*]` / `[user with cond]`). The
   * assignable refs are captured (phantom) so §16.3 can type a written subject against this relation. */
  assign<const Refs extends readonly AssignRef[]>(
    ...refs: Refs
  ): RelationSpec<RefString<Refs[number]>>;
  /** Reuse another relation on the same object (OpenFGA's computed userset). Not directly writable. */
  from(relation: string): RelationSpec<never>;
  /** Follow `tupleset` to other objects and check `relation` there (the arrow / tuple-to-userset, C9+). */
  arrow(tupleset: string, relation: string): RelationSpec<never>;
  /** Union — granted if any child grants. Assignable refs are the union of the children's. */
  or<const C extends readonly RelationSpec[]>(
    ...children: C
  ): RelationSpec<AssignableOf<C[number]>>;
  /** Intersection — granted only if every child grants. */
  and<const C extends readonly RelationSpec[]>(
    ...children: C
  ): RelationSpec<AssignableOf<C[number]>>;
  /** Exclusion — granted by `base` unless also granted by `subtract`. */
  butNot<B extends RelationSpec, Sub extends RelationSpec>(
    base: B,
    subtract: Sub,
  ): RelationSpec<AssignableOf<B> | AssignableOf<Sub>>;
  /** A conditioned assignable reference: `type` granted only while the named `condition` holds (§15).
   * Declare the condition itself in {@link DefineModelOptions.conditions} (via {@link condition}). */
  with<T extends string>(type: T, condition: string): WithRef<T>;
}

/** {@link Toolkit.type} — return a {@link TypeSpec} for an empty type, or one carrying the given relations.
 * Split into overloads so the empty case infers `Record<string, never>` (no relations) without a cast. */
function defineType(): TypeSpec<Record<string, never>>;
function defineType<R extends Relations>(relations: R): TypeSpec<R>;
function defineType(relations?: Relations): TypeSpec<Relations> {
  return relations === undefined ? { relations: {} } : { relations };
}

// The toolkit combinators as standalone generic functions: each carries the same generic signature as its
// {@link Toolkit} method, so the phantom assignable-ref type `A` flows out (§16.3). `rel` infers `A` from the
// return-type context, so no cast is needed.

/** {@link Toolkit.assign}. */
function assign<const Refs extends readonly AssignRef[]>(
  ...refs: Refs
): RelationSpec<RefString<Refs[number]>> {
  return rel({ kind: 'assign', refs });
}
/** {@link Toolkit.from}. */
function from(relation: string): RelationSpec<never> {
  return rel({ kind: 'computed', relation });
}
/** {@link Toolkit.arrow}. */
function arrow(tupleset: string, relation: string): RelationSpec<never> {
  return rel({ kind: 'arrow', tupleset, relation });
}
/** {@link Toolkit.or}. */
function or<const C extends readonly RelationSpec[]>(
  ...children: C
): RelationSpec<AssignableOf<C[number]>> {
  return rel({ kind: 'union', children: children.map(nodeOf) });
}
/** {@link Toolkit.and}. */
function and<const C extends readonly RelationSpec[]>(
  ...children: C
): RelationSpec<AssignableOf<C[number]>> {
  return rel({ kind: 'intersection', children: children.map(nodeOf) });
}
/** {@link Toolkit.butNot}. */
function butNot<B extends RelationSpec, Sub extends RelationSpec>(
  base: B,
  subtract: Sub,
): RelationSpec<AssignableOf<B> | AssignableOf<Sub>> {
  return rel({ kind: 'exclusion', base: nodeOf(base), subtract: nodeOf(subtract) });
}
/** {@link Toolkit.with} (a function name can't be the `with` keyword; bound to `with` in the toolkit). */
function withRef<T extends string>(type: T, condition: string): WithRef<T> {
  return { type, condition };
}

const TOOLKIT: Toolkit = {
  type: defineType,
  assign,
  from,
  arrow,
  or,
  and,
  butNot,
  with: withRef,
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
  const base =
    ref.wildcard === true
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
    .with(
      { kind: 'arrow' },
      (n): OpenFgaUserset => ({
        tupleToUserset: {
          tupleset: { relation: n.tupleset },
          computedUserset: { relation: n.relation },
        },
      }),
    )
    .with(
      { kind: 'union' },
      (n): OpenFgaUserset => ({ union: { child: n.children.map(toUserset) } }),
    )
    .with(
      { kind: 'intersection' },
      (n): OpenFgaUserset => ({ intersection: { child: n.children.map(toUserset) } }),
    )
    .with(
      { kind: 'exclusion' },
      (n): OpenFgaUserset => ({
        difference: { base: toUserset(n.base), subtract: toUserset(n.subtract) },
      }),
    )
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
 * import { deepStrictEqual as assertEquals } from 'node:assert/strict';
 * import { defineModel } from '@zanzibar-ts/core/model';
 * import { createEngine } from '@zanzibar-ts/core';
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
    toTypeDefinition(type, spec),
  );
  const conditionEntries = Object.entries(options.conditions ?? {});
  const conditions: Record<string, OpenFgaCondition> = {};
  for (const [name, spec] of conditionEntries) conditions[name] = toCondition(name, spec);

  const json: OpenFgaJsonModel =
    conditionEntries.length === 0
      ? { schema_version: '1.1', type_definitions: typeDefinitions }
      : { schema_version: '1.1', type_definitions: typeDefinitions, conditions };

  const built = buildModel(json);
  if (!built.ok) throw new ModelDefinitionError(built.error.category, built.error.message);
  return { ...built.value, __typed: true };
}
