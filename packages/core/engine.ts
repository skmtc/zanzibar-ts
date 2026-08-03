// The engine's public surface (CHECKLIST §3.7, docs/07-engine-api). `buildModel` (in `@/model/build`)
// produces a validated `Model`; `createEngine` pairs it with a tuple store and exposes string-based
// check / expand / listObjects whose evaluation outcomes are VALUES (`Outcome`), not exceptions.
// Genuine programming faults still throw. The string surface mirrors OpenFGA's external shape so the
// conformance ours-driver is a thin rename adapter (the one allowed `core → conformance` bridge).

import type { ErrorCategory } from '@zanzibar-ts/model/errors';
import type { ExpandTree } from '@zanzibar-ts/model/expand-tree';
import { err, ok, type Result } from '#result.ts';
import type { Model } from '#model/types.ts';
import type { AssignableOf, Schema, TypedModel } from '#model/define.ts';
import type { Tuple, TupleCondition } from '#tuple/types.ts';
import { parseObjectRef, parseSubject } from '#tuple/tuple.ts';
import { MemoryStore } from '#store/memory.ts';
import { OverlayStore } from '#store/overlay.ts';
import { RequestCache } from '#store/request-cache.ts';
import type { TupleStore } from '#store/types.ts';
import {
  type Consistency,
  type ConsistencyToken,
  FreshSessionStore,
  isSessionStore,
  type SessionStore,
} from '#store/session.ts';
import { DEFAULT_MAX_DEPTH, DEFAULT_MAX_STEPS, type EvalCtx } from '#eval/context.ts';
import { CollectingTracer } from '#eval/trace.ts';
import type { Explanation, Tracer } from '#eval/trace.ts';
import { EvalError } from '#eval/errors.ts';
import { check as evalCheck } from '#eval/check.ts';
import { expand as evalExpand } from '#eval/expand.ts';
import { listObjects as evalListObjects } from '#eval/list-objects.ts';
import { listUsers as evalListUsers } from '#eval/list-users.ts';

/** An evaluation outcome: a value, or a categorized error (the tri-state `error`, docs/05 §1/§6). */
export type Outcome<T> = Result<T, ErrorCategory>;

/** Tuple in external string form (`object`, `relation`, `subject`) — what callers write. May carry a
 * {@link TupleCondition} (§15): the condition the tuple is written `with`, plus an optional baked context. */
export interface TupleInput {
  /** The object reference (`type:id`) the tuple is written on. */
  readonly object: string;
  /** The relation the tuple grants. */
  readonly relation: string;
  /** The subject (user or userset) the relation is granted to. */
  readonly subject: string;
  /** Optional CEL condition (§15) the tuple is written `with`, plus an optional baked context. */
  readonly condition?: TupleCondition;
}

/** The per-request CEL context (§15.5): parameter values + ephemeral contextual tuples a read evaluates
 * conditions against. Both optional — absent for an unconditioned (ReBAC) query. */
export interface RequestContext {
  /** Parameter values the direct-leaf condition is evaluated against (merged over a tuple's baked context). */
  readonly context?: Record<string, unknown>;
  /** Ephemeral tuples that exist only for this request — never persisted (docs/13). */
  readonly contextualTuples?: readonly TupleInput[];
}

/** A `check` query: does `subject` hold `relation` on `object`? */
export interface CheckRequest extends RequestContext {
  /** The object reference (`type:id`) to check. */
  readonly object: string;
  /** The relation to check. */
  readonly relation: string;
  /** The subject whose access is being checked. */
  readonly subject: string;
}
/** An `expand` query: the userset tree of `object#relation`. */
export interface ExpandRequest {
  /** The object reference (`type:id`) to expand. */
  readonly object: string;
  /** The relation to expand. */
  readonly relation: string;
}
/** A `listObjects` query: the objects of `type` on which `subject` holds `relation`. */
export interface ListObjectsRequest extends RequestContext {
  /** The subject whose accessible objects are enumerated. */
  readonly subject: string;
  /** The object type to enumerate. */
  readonly type: string;
  /** The relation the subject must hold. */
  readonly relation: string;
}
/** A `listUsers` query: the users of `userType` holding `relation` on `object` (§14). */
export interface ListUsersRequest extends RequestContext {
  /** The object reference (`type:id`) whose users are enumerated. */
  readonly object: string;
  /** The relation the users must hold. */
  readonly relation: string;
  /** The subject type to enumerate (concrete users; §14). */
  readonly userType: string;
}

/** Optional configuration for {@link createEngine}. */
export interface EngineOptions {
  /** The tuple store backing the engine; defaults to an in-memory store. */
  readonly store?: TupleStore;
  /** The resolution depth cap; defaults to {@link DEFAULT_MAX_DEPTH}. */
  readonly maxDepth?: number;
  /** The per-query resolution WORK cap (§9.7); defaults to {@link DEFAULT_MAX_STEPS}. Bounds how many
   * resolutions one query may perform, which the depth cap alone does not — see {@link DEFAULT_MAX_STEPS}. */
  readonly maxSteps?: number;
  /** Optional resolution-path recorder (CHECKLIST §6); off by default. */
  readonly tracer?: Tracer;
}

/** The string-based public surface: write/delete tuples and run check / expand / list queries,
 * whose evaluation outcomes are returned as {@link Outcome} values rather than thrown. */
export interface Engine {
  /** Persist tuples; returns a {@link ConsistencyToken} (a freshness floor — docs/09) covering the write. */
  write(tuples: readonly TupleInput[]): Promise<ConsistencyToken>;
  /** Remove tuples; returns a {@link ConsistencyToken} covering the delete. */
  delete(tuples: readonly TupleInput[]): Promise<ConsistencyToken>;
  /** Resolve whether `subject` holds `relation` on `object` (docs/07). */
  check(request: CheckRequest, consistency?: Consistency): Promise<Outcome<boolean>>;
  /** Resolve a check AND return a structured {@link Explanation} — the decision plus the resolution path
   * the engine walked (the §6 tracer surfaced as a why-allowed/why-denied). */
  explain(request: CheckRequest, consistency?: Consistency): Promise<Outcome<Explanation>>;
  /** Return the shallow userset tree of `object#relation`. */
  expand(request: ExpandRequest, consistency?: Consistency): Promise<Outcome<ExpandTree>>;
  /** Enumerate the objects of a type on which `subject` holds `relation`. */
  listObjects(
    request: ListObjectsRequest,
    consistency?: Consistency,
  ): Promise<Outcome<readonly string[]>>;
  /** The reverse of listObjects (§14): the users of `userType` holding `relation` on `object`. */
  listUsers(
    request: ListUsersRequest,
    consistency?: Consistency,
  ): Promise<Outcome<readonly string[]>>;
}

// --- Type-safe surface (§16.3) — the schema `S` from `defineModel` constrains every query at compile time. ---
// The floor (docs/14, Decision 3): `object`/`subject` must be `<knownType>:<id>`, and `relation` must be a
// relation of the object's type. Each request is a DISTRIBUTIVE union over the type names, so the relation is
// checked against the SPECIFIC type parsed from the `object`/`type` field — a wrong relation won't compile.
// Typing is purely compile-time; at runtime a `TypedEngine` IS the string-based {@link Engine} (erased).

/** The object-type names declared in schema `S`. */
export type TypeName<S extends Schema> = keyof S & string;

/** The relation names of type `T` in schema `S`. */
export type RelationOf<S extends Schema, T extends TypeName<S>> = keyof S[T]['relations'] & string;

/** A reference to any object/subject of a known type (the §16.3 floor: type prefix checked, id free). Covers
 * direct (`user:anne`), userset (`group:eng#member`), and wildcard (`user:*`) — all of the form `type:rest`. */
export type AnyRef<S extends Schema> = `${TypeName<S>}:${string}`;

/** Per-request CEL context typed against `S`: contextual tuples must themselves be valid {@link TypedTuple}s. */
export interface TypedRequestContext<S extends Schema> {
  /** Parameter values the direct-leaf condition is evaluated against. */
  readonly context?: Record<string, unknown>;
  /** Ephemeral tuples that exist only for this request (never persisted). */
  readonly contextualTuples?: readonly TypedTuple<S>[];
}

/** A relationship tuple typed against `S`: `object` is `<T>:<id>`, `relation` is a relation of `T`, `subject`
 * any known-type ref. Distributive over `T` so the relation is checked against the object's actual type.
 * (The §16.3 floor — used for contextual tuples; written tuples use the stricter {@link TypedWriteTuple}.) */
export type TypedTuple<S extends Schema> = {
  [T in TypeName<S>]: {
    readonly object: `${T}:${string}`;
    readonly relation: RelationOf<S, T>;
    readonly subject: AnyRef<S>;
    /** Optional condition (§15) the tuple is written `with`. */
    readonly condition?: TupleCondition;
  };
}[TypeName<S>];

/** Map a directly-assignable ref string to the subject form a tuple writes (the §16.3 ceiling): a wildcard
 * `'user:*'` stays literal, a userset `'group#member'` becomes `group:<id>#member`, and a plain type `'user'`
 * becomes `user:<id>`. Distributes over a union of refs; `never` (a non-assignable relation) maps to `never`. */
export type RefToSubject<A extends string> = A extends `${infer Ty}:*`
  ? `${Ty}:*`
  : A extends `${infer Ty}#${infer Rel}`
    ? `${Ty}:${string}#${Rel}`
    : `${A}:${string}`;

/** A WRITTEN tuple typed against `S` (the §16.3 ceiling): like {@link TypedTuple} but `subject` is constrained
 * PER RELATION to the subject forms that relation actually declares as directly-assignable. Distributive over
 * both the object type `T` and its relation `R`, so writing `document:x#editor` only accepts `editor`'s
 * declared subject types — and a computed/arrow relation (no assignable refs) accepts `never` (not writable). */
export type TypedWriteTuple<S extends Schema> = {
  [T in TypeName<S>]: {
    [R in RelationOf<S, T>]: {
      readonly object: `${T}:${string}`;
      readonly relation: R;
      readonly subject: RefToSubject<AssignableOf<S[T]['relations'][R]>>;
      /** Optional condition (§15) the tuple is written `with`. */
      readonly condition?: TupleCondition;
    };
  }[RelationOf<S, T>];
}[TypeName<S>];

/** A `check` query typed against `S` (relation checked against the object's type). */
export type TypedCheckRequest<S extends Schema> = {
  [T in TypeName<S>]: {
    readonly object: `${T}:${string}`;
    readonly relation: RelationOf<S, T>;
    readonly subject: AnyRef<S>;
  };
}[TypeName<S>] &
  TypedRequestContext<S>;

/** An `expand` query typed against `S` (relation checked against the object's type). */
export type TypedExpandRequest<S extends Schema> = {
  [T in TypeName<S>]: { readonly object: `${T}:${string}`; readonly relation: RelationOf<S, T> };
}[TypeName<S>];

/** A `listObjects` query typed against `S` (relation checked against `type`). */
export type TypedListObjectsRequest<S extends Schema> = {
  [T in TypeName<S>]: {
    readonly subject: AnyRef<S>;
    readonly type: T;
    readonly relation: RelationOf<S, T>;
  };
}[TypeName<S>] &
  TypedRequestContext<S>;

/** A `listUsers` query typed against `S` (relation checked against the object's type; `userType` a known type). */
export type TypedListUsersRequest<S extends Schema> = {
  [T in TypeName<S>]: {
    readonly object: `${T}:${string}`;
    readonly relation: RelationOf<S, T>;
    readonly userType: TypeName<S>;
  };
}[TypeName<S>] &
  TypedRequestContext<S>;

/** The schema-typed engine surface (§16.3): identical to {@link Engine} at runtime, but every query is
 * constrained by the authored schema `S` so an invalid `(type, relation, subject-type)` is a compile error. */
export interface TypedEngine<S extends Schema> {
  /** Persist tuples (each typed against `S`, with `subject` constrained to the relation's declared assignable
   * types — the §16.3 ceiling); returns a {@link ConsistencyToken} covering the write. */
  write(tuples: readonly TypedWriteTuple<S>[]): Promise<ConsistencyToken>;
  /** Remove tuples (each typed against `S`, subject per relation); returns a {@link ConsistencyToken}. */
  delete(tuples: readonly TypedWriteTuple<S>[]): Promise<ConsistencyToken>;
  /** Resolve whether `subject` holds `relation` on `object`, all typed against `S`. */
  check(request: TypedCheckRequest<S>, consistency?: Consistency): Promise<Outcome<boolean>>;
  /** Resolve a check AND return a structured {@link Explanation}, typed against `S`. */
  explain(request: TypedCheckRequest<S>, consistency?: Consistency): Promise<Outcome<Explanation>>;
  /** Return the shallow userset tree of `object#relation`, typed against `S`. */
  expand(request: TypedExpandRequest<S>, consistency?: Consistency): Promise<Outcome<ExpandTree>>;
  /** Enumerate the objects of `type` on which `subject` holds `relation`, typed against `S`. */
  listObjects(
    request: TypedListObjectsRequest<S>,
    consistency?: Consistency,
  ): Promise<Outcome<readonly string[]>>;
  /** The reverse of listObjects (§14): the users of `userType` holding `relation` on `object`, typed against `S`. */
  listUsers(
    request: TypedListUsersRequest<S>,
    consistency?: Consistency,
  ): Promise<Outcome<readonly string[]>>;
}

function parseTupleInput(input: TupleInput): Tuple {
  const object = parseObjectRef(input.object);
  if (!object.ok) throw new EvalError('invalid_tuple', object.error);
  const subject = parseSubject(input.subject);
  if (!subject.ok) throw new EvalError('invalid_tuple', subject.error);
  return {
    object: object.value,
    relation: input.relation,
    subject: subject.value,
    condition: input.condition,
  };
}

/** Run an evaluation thunk, catching `EvalError` into the `Outcome` error channel. */
async function outcome<T>(compute: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return ok(await compute());
  } catch (e) {
    if (e instanceof EvalError) return err(e.category);
    throw e; // genuine bug, not an evaluation outcome
  }
}

/** A read defaults to the cheapest mode — the in-memory store is always fresh, so this costs nothing there. */
const DEFAULT_CONSISTENCY: Consistency = { mode: 'minimize-latency' };
/** Writes always go to the primary (D1 'first-primary'); the returned bookmark covers the write. */
const WRITE_CONSISTENCY: Consistency = { mode: 'full-consistency' };

/**
 * Pair a validated model with a tuple store to produce a query engine.
 *
 * Given a {@link TypedModel} from `defineModel`, returns a schema-typed {@link TypedEngine} whose queries are
 * constrained by the authored schema — an invalid `(type, relation, subject-type)` combination is a compile
 * error. Given a plain {@link Model} from `buildModel`, returns the string-typed {@link Engine}. The two are
 * the same object at runtime; the typing is erased.
 *
 * @param model The authorization model — a {@link TypedModel} (typed surface) or {@link Model} (string surface).
 * @param options Optional store, depth cap, and tracer ({@link EngineOptions}).
 * @returns A {@link TypedEngine} for a `TypedModel`, else an {@link Engine}.
 */
export function createEngine<S extends Schema>(
  model: TypedModel<S>,
  options?: EngineOptions,
): TypedEngine<S>;
/** Pair a plain {@link Model} (from `buildModel`) with a store to produce the string-based {@link Engine}. */
export function createEngine(model: Model, options?: EngineOptions): Engine;
export function createEngine(model: Model, options: EngineOptions = {}): Engine {
  const base = options.store ?? new MemoryStore();
  // Consistency / zookies (§11): every op runs inside a store SESSION at a requested consistency, and writes
  // report the post-op bookmark (token). A store that doesn't natively support sessions (e.g. MemoryStore) is
  // wrapped to satisfy `SessionStore` with always-fresh semantics, so the codepath below is backend-uniform.
  const store: SessionStore = isSessionStore(base) ? base : new FreshSessionStore(base);
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;

  // A READ evaluation (check / listObjects / expand) is read-only, so wrapping the session's store in a fresh
  // per-call RequestCache (§10.5) collapses the evaluator's many — and, for listObjects, per-candidate —
  // repeated reads of the same coordinate into ONE store hit. Transparent to results; matters for D1 latency.
  // §15.5: contextual tuples (if any) ride a read-only `OverlayStore` UNDER the cache; the CEL `context` map
  // rides on the `EvalCtx`. Both default-absent, so the unconditioned path is byte-identical (bare store).
  const readCtx = (
    consistency: Consistency,
    request?: RequestContext,
    tracer: Tracer | undefined = options.tracer,
  ): EvalCtx => {
    const sessionStore = store.session(consistency).store;
    const extra = request?.contextualTuples;
    const base =
      extra !== undefined && extra.length > 0
        ? new OverlayStore(sessionStore, extra.map(parseTupleInput))
        : sessionStore;
    return {
      model,
      store: new RequestCache(base),
      maxDepth,
      maxSteps,
      tracer,
      context:
        request?.context !== undefined ? new Map(Object.entries(request.context)) : undefined,
    };
  };

  const mutate = (
    op: (store: TupleStore, tuples: readonly Tuple[]) => Promise<void>,
    tuples: readonly TupleInput[],
  ): Promise<ConsistencyToken> => {
    // Parse SYNCHRONOUSLY: a malformed tuple is a genuine setup fault and throws here, before any store
    // work — preserving the pre-§11 contract (`write`/`delete` throw, they don't reject).
    const parsed = tuples.map(parseTupleInput);
    const session = store.session(WRITE_CONSISTENCY);
    return op(session.store, parsed).then(() => session.bookmark());
  };

  return {
    write: (tuples) => mutate((s, t) => s.write(t), tuples),
    delete: (tuples) => mutate((s, t) => s.delete(t), tuples),

    check: (request, consistency = DEFAULT_CONSISTENCY) =>
      outcome(() => {
        const object = parseObjectRef(request.object);
        if (!object.ok) throw new EvalError('validation', object.error);
        const subject = parseSubject(request.subject);
        if (!subject.ok) throw new EvalError('validation', subject.error);
        return evalCheck(readCtx(consistency, request), {
          object: object.value,
          relation: request.relation,
          subject: subject.value,
        });
      }),

    explain: (request, consistency = DEFAULT_CONSISTENCY) =>
      outcome(async () => {
        const object = parseObjectRef(request.object);
        if (!object.ok) throw new EvalError('validation', object.error);
        const subject = parseSubject(request.subject);
        if (!subject.ok) throw new EvalError('validation', subject.error);
        // A one-off CollectingTracer for THIS call (independent of any engine-wide `options.tracer`), so
        // the explanation is exactly this query's resolution path.
        const tracer = new CollectingTracer();
        const decision = await evalCheck(readCtx(consistency, request, tracer), {
          object: object.value,
          relation: request.relation,
          subject: subject.value,
        });
        return {
          object: request.object,
          relation: request.relation,
          subject: request.subject,
          decision,
          path: tracer.events,
          stats: tracer.stats,
        };
      }),

    expand: (request, consistency = DEFAULT_CONSISTENCY) =>
      outcome(() => {
        const object = parseObjectRef(request.object);
        if (!object.ok) throw new EvalError('validation', object.error);
        return evalExpand(readCtx(consistency), {
          object: object.value,
          relation: request.relation,
        });
      }),

    listObjects: (request, consistency = DEFAULT_CONSISTENCY) =>
      outcome(() => {
        const subject = parseSubject(request.subject);
        if (!subject.ok) throw new EvalError('validation', subject.error);
        return evalListObjects(readCtx(consistency, request), {
          subject: subject.value,
          type: request.type,
          relation: request.relation,
        });
      }),

    listUsers: (request, consistency = DEFAULT_CONSISTENCY) =>
      outcome(() => {
        const object = parseObjectRef(request.object);
        if (!object.ok) throw new EvalError('validation', object.error);
        return evalListUsers(readCtx(consistency, request), {
          object: object.value,
          relation: request.relation,
          userType: request.userType,
        });
      }),
  };
}
