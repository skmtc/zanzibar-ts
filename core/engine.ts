// The engine's public surface (CHECKLIST §3.7, docs/07-engine-api). `buildModel` (in `@/model/build`)
// produces a validated `Model`; `createEngine` pairs it with a tuple store and exposes string-based
// check / expand / listObjects whose evaluation outcomes are VALUES (`Outcome`), not exceptions.
// Genuine programming faults still throw. The string surface mirrors OpenFGA's external shape so the
// conformance ours-driver is a thin rename adapter (the one allowed `core → conformance` bridge).

import type { ErrorCategory } from '@zts/model/errors';
import type { ExpandTree } from '@zts/model/expand-tree';
import { err, ok, type Result } from '@/result.ts';
import type { Model } from '@/model/types.ts';
import type { Tuple, TupleCondition } from '@/tuple/types.ts';
import { parseObjectRef, parseSubject } from '@/tuple/tuple.ts';
import { MemoryStore } from '@/store/memory.ts';
import { OverlayStore } from '@/store/overlay.ts';
import { RequestCache } from '@/store/request-cache.ts';
import type { TupleStore } from '@/store/types.ts';
import {
  type Consistency,
  type ConsistencyToken,
  FreshSessionStore,
  isSessionStore,
  type SessionStore,
} from '@/store/session.ts';
import { DEFAULT_MAX_DEPTH, type EvalCtx } from '@/eval/context.ts';
import type { Tracer } from '@/eval/trace.ts';
import { EvalError } from '@/eval/errors.ts';
import { check as evalCheck } from '@/eval/check.ts';
import { expand as evalExpand } from '@/eval/expand.ts';
import { listObjects as evalListObjects } from '@/eval/list-objects.ts';
import { listUsers as evalListUsers } from '@/eval/list-users.ts';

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
 * Pair a validated {@link Model} with a tuple store to produce the string-based {@link Engine} surface.
 * @param model The validated authorization model (from `buildModel`).
 * @param options Optional store, depth cap, and tracer ({@link EngineOptions}).
 * @returns An {@link Engine} exposing write/delete and check / expand / list queries.
 */
export function createEngine(model: Model, options: EngineOptions = {}): Engine {
  const base = options.store ?? new MemoryStore();
  // Consistency / zookies (§11): every op runs inside a store SESSION at a requested consistency, and writes
  // report the post-op bookmark (token). A store that doesn't natively support sessions (e.g. MemoryStore) is
  // wrapped to satisfy `SessionStore` with always-fresh semantics, so the codepath below is backend-uniform.
  const store: SessionStore = isSessionStore(base) ? base : new FreshSessionStore(base);
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

  // A READ evaluation (check / listObjects / expand) is read-only, so wrapping the session's store in a fresh
  // per-call RequestCache (§10.5) collapses the evaluator's many — and, for listObjects, per-candidate —
  // repeated reads of the same coordinate into ONE store hit. Transparent to results; matters for D1 latency.
  // §15.5: contextual tuples (if any) ride a read-only `OverlayStore` UNDER the cache; the CEL `context` map
  // rides on the `EvalCtx`. Both default-absent, so the unconditioned path is byte-identical (bare store).
  const readCtx = (consistency: Consistency, request?: RequestContext): EvalCtx => {
    const sessionStore = store.session(consistency).store;
    const extra = request?.contextualTuples;
    const base = extra !== undefined && extra.length > 0
      ? new OverlayStore(sessionStore, extra.map(parseTupleInput))
      : sessionStore;
    return {
      model,
      store: new RequestCache(base),
      maxDepth,
      tracer: options.tracer,
      context: request?.context !== undefined
        ? new Map(Object.entries(request.context))
        : undefined,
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
