/**
 * `@zanzibar-ts/core` — a TypeScript-native, Zanzibar-style **relationship-based authorization** (ReBAC) engine.
 *
 * It runs **in-process**: a check is a ~microsecond function call, not a network round-trip, and the engine
 * bundles to ~29KB for Cloudflare Workers and the edge. You describe a permission *model*, store
 * *relationships* (tuples), and ask *check* / *list* questions. Evaluation outcomes are {@link Result}
 * VALUES — a decision never throws, so "deny" and "couldn't decide" stay distinct.
 *
 * This module is the curated front door — the one sanctioned barrel (every other path is imported directly,
 * e.g. `@zanzibar-ts/core/store/d1` for the Cloudflare D1 store). The headline symbols are {@link buildModel}
 * (OpenFGA JSON → validated {@link Model}), {@link createEngine} ({@link Model} + store → {@link Engine}), and
 * the {@link MemoryStore} default backend; {@link parseOpenFgaModel} hardens an untrusted-JSON boundary. For
 * a TypeScript-native, type-safe authoring experience use the {@link defineModel} builder (also at
 * `@zanzibar-ts/core/model`), which makes `createEngine` return a schema-typed {@link TypedEngine}.
 *
 * @example A nested-group grant, end to end (in-memory)
 * ```ts
 * import { deepStrictEqual as assertEquals } from 'node:assert/strict';
 * import { buildModel, createEngine } from '@zanzibar-ts/core';
 *
 * // viewer = anyone directly assigned, OR a member of an assigned group.
 * const built = buildModel({
 *   schema_version: '1.1',
 *   type_definitions: [
 *     { type: 'user' },
 *     {
 *       type: 'group',
 *       relations: { member: { this: {} } },
 *       metadata: { relations: { member: { directly_related_user_types: [{ type: 'user' }] } } },
 *     },
 *     {
 *       type: 'document',
 *       relations: { viewer: { this: {} } },
 *       metadata: {
 *         relations: {
 *           viewer: { directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }] },
 *         },
 *       },
 *     },
 *   ],
 * });
 * if (!built.ok) throw new Error(built.error.message);
 *
 * const engine = createEngine(built.value);
 * await engine.write([
 *   { object: 'group:eng', relation: 'member', subject: 'user:anne' },
 *   { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
 * ]);
 *
 * const decision = await engine.check({
 *   object: 'document:readme',
 *   relation: 'viewer',
 *   subject: 'user:anne',
 * });
 * assertEquals(decision, { ok: true, value: true }); // anne is a viewer via group:eng#member
 * ```
 *
 * @module
 */

// --- Primary API ----------------------------------------------------------------------------------------
export { createEngine } from '#engine.ts';
export type {
  CheckRequest,
  Engine,
  EngineOptions,
  ExpandRequest,
  ListObjectsRequest,
  ListUsersRequest,
  Outcome,
  RequestContext,
  TupleInput,
} from '#engine.ts';

// The schema-typed query surface (§16.3) — `createEngine(defineModel(...))` returns a `TypedEngine<S>`.
export type {
  AnyRef,
  RefToSubject,
  RelationOf,
  TypedCheckRequest,
  TypedEngine,
  TypedExpandRequest,
  TypedListObjectsRequest,
  TypedListUsersRequest,
  TypedRequestContext,
  TypedTuple,
  TypedWriteTuple,
  TypeName,
} from '#engine.ts';

export { buildModel, MAX_REWRITE_DEPTH } from '#model/build.ts';
export type { ModelError } from '#model/build.ts';
export { parseOpenFgaModel } from '#model/parse.ts';

// The typed model builder (§16.2) — also at `@zanzibar-ts/core/model`; author models in TypeScript, no OpenFGA JSON.
export { condition, defineModel, ModelDefinitionError } from '#model/define.ts';
export type {
  AssignableOf,
  AssignRef,
  ConditionSpec,
  DefineModelOptions,
  RefString,
  Relations,
  RelationSpec,
  Schema,
  Toolkit,
  TypedModel,
  TypeSpec,
  WithRef,
} from '#model/define.ts';

// --- Model IR (the validated, normalized shape `buildModel` returns) ------------------------------------
export type {
  CelType,
  ConditionDef,
  Model,
  RelationDef,
  RewriteExpr,
  TypeDef,
  TypeRestriction,
} from '#model/types.ts';
export type { CelAst, CelBinaryOp, CelCallee, CelParseError, CelUnaryOp } from '#eval/cel/ast.ts';
export type { CelValue } from '#eval/cel/value.ts';
export type { ExpandTree } from '@zanzibar-ts/model/expand-tree';

// --- OpenFGA JSON authorization-model format (the input to `buildModel`) --------------------------------
export type {
  OpenFgaComputedUserset,
  OpenFgaCondition,
  OpenFgaConditionParamType,
  OpenFgaDifference,
  OpenFgaIntersection,
  OpenFgaJsonModel,
  OpenFgaRelationMetadata,
  OpenFgaRelationReference,
  OpenFgaThis,
  OpenFgaTupleToUserset,
  OpenFgaTypeDefinition,
  OpenFgaTypeMetadata,
  OpenFgaUnion,
  OpenFgaUserset,
} from '@zanzibar-ts/model/openfga-model';

// --- Tuples ---------------------------------------------------------------------------------------------
export type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';

// --- Stores (the in-memory default; D1 lives at `@zanzibar-ts/core/store/d1`) -----------------------------------
export { MemoryStore } from '#store/memory.ts';
export type { ObjectRelation, TupleStore } from '#store/types.ts';

// --- Consistency / zookies (§11) ------------------------------------------------------------------------
export { FreshSessionStore, isSessionStore } from '#store/session.ts';
export type { Consistency, ConsistencyToken, SessionStore, StoreSession } from '#store/session.ts';

// --- Versioned model storage (§12) ----------------------------------------------------------------------
export { MemoryModelStore } from '#store/model-memory.ts';
export { formatModelId } from '#store/model-types.ts';
export type { ModelStore, StoredModel } from '#store/model-types.ts';

// --- Tracing & explanations (off by default; `explain` opts in per call) --------------------------------
export { CollectingTracer, formatExplanation } from '#eval/trace.ts';
export type { Explanation, TraceEvent, TraceKind, Tracer, TraceStats } from '#eval/trace.ts';

// --- Errors & Result ------------------------------------------------------------------------------------
export { err, ok } from '#result.ts';
export type { Result } from '#result.ts';
export { ERROR_CATEGORIES } from '@zanzibar-ts/model/errors';
export type { ErrorCategory } from '@zanzibar-ts/model/errors';

export { VERSION } from '#version.ts';
