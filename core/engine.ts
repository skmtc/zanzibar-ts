// The engine's public surface (CHECKLIST §3.7, docs/07-engine-api). `buildModel` (in `@/model/build`)
// produces a validated `Model`; `createEngine` pairs it with a tuple store and exposes string-based
// check / expand / listObjects whose evaluation outcomes are VALUES (`Outcome`), not exceptions.
// Genuine programming faults still throw. The string surface mirrors OpenFGA's external shape so the
// conformance ours-driver is a thin rename adapter (the one allowed `core → conformance` bridge).

import type { ErrorCategory } from '@zts/model/errors';
import type { ExpandTree } from '@zts/model/expand-tree';
import { err, ok, type Result } from '@/result.ts';
import type { Model } from '@/model/types.ts';
import type { Tuple } from '@/tuple/types.ts';
import { parseObjectRef, parseSubject } from '@/tuple/tuple.ts';
import { MemoryStore } from '@/store/memory.ts';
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

/** Tuple in external string form (`object`, `relation`, `subject`) — what callers write. */
export interface TupleInput {
  readonly object: string;
  readonly relation: string;
  readonly subject: string;
}

export interface CheckRequest {
  readonly object: string;
  readonly relation: string;
  readonly subject: string;
}
export interface ExpandRequest {
  readonly object: string;
  readonly relation: string;
}
export interface ListObjectsRequest {
  readonly subject: string;
  readonly type: string;
  readonly relation: string;
}
export interface ListUsersRequest {
  readonly object: string;
  readonly relation: string;
  /** The subject type to enumerate (concrete users; §14). */
  readonly userType: string;
}

export interface EngineOptions {
  readonly store?: TupleStore;
  readonly maxDepth?: number;
  /** Optional resolution-path recorder (CHECKLIST §6); off by default. */
  readonly tracer?: Tracer;
}

export interface Engine {
  /** Persist tuples; returns a {@link ConsistencyToken} (a freshness floor — docs/09) covering the write. */
  write(tuples: readonly TupleInput[]): Promise<ConsistencyToken>;
  /** Remove tuples; returns a {@link ConsistencyToken} covering the delete. */
  delete(tuples: readonly TupleInput[]): Promise<ConsistencyToken>;
  check(request: CheckRequest, consistency?: Consistency): Promise<Outcome<boolean>>;
  expand(request: ExpandRequest, consistency?: Consistency): Promise<Outcome<ExpandTree>>;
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
  return { object: object.value, relation: input.relation, subject: subject.value };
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
  const readCtx = (consistency: Consistency): EvalCtx => ({
    model,
    store: new RequestCache(store.session(consistency).store),
    maxDepth,
    tracer: options.tracer,
  });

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
        return evalCheck(readCtx(consistency), {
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
        return evalListObjects(readCtx(consistency), {
          subject: subject.value,
          type: request.type,
          relation: request.relation,
        });
      }),

    listUsers: (request, consistency = DEFAULT_CONSISTENCY) =>
      outcome(() => {
        const object = parseObjectRef(request.object);
        if (!object.ok) throw new EvalError('validation', object.error);
        return evalListUsers(readCtx(consistency), {
          object: object.value,
          relation: request.relation,
          userType: request.userType,
        });
      }),
  };
}
