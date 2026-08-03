// `check` (forward resolution) — the secret-weapon path (CHECKLIST §3.4/§3.5/§3.6a). Walks the
// relation's rewrite tree depth-first, composing the set operators (§3.4) over the traversal
// mechanics (§3.5): a per-query memo keyed by `(object, relation, subject)`, cycle fencing via a
// pending-stack on that key, and a depth counter incremented on computed/userset/arrow hops.
// Resolution errors are thrown (`EvalError`) and caught at the engine/driver boundary.
//
// CYCLE SOUNDNESS (§9.3a): a cut cycle returns `false`, but that `false` was computed under the assumption
// that a still-pending ancestor is `false`. Caching it would POISON the key — a later read (especially a
// NEGATION) would see the wrong value and over-grant. So each resolution carries a `lowlink` (the minimum
// depth of any still-pending node its subtree touched); a result is memoized only when `lowlink >= depth`,
// i.e. it did not depend on an enclosing open cycle. Acyclic resolution never touches a pending node, so
// `lowlink` stays ∞ and memoization is unchanged (full caching).

import { match } from 'ts-pattern';
import type { ObjectRef, Subject, TupleCondition } from '#tuple/types.ts';
import { serializeObjectRef, serializeSubject, subjectsEqual } from '#tuple/tuple.ts';
import type { RewriteExpr, TypeRestriction } from '#model/types.ts';
import { relationDef } from '#model/query.ts';
import { EvalError } from '#eval/errors.ts';
import type { EvalCtx } from '#eval/context.ts';
import type { TraceKind } from '#eval/trace.ts';
import { type CelContext, evalCondition } from '#eval/cel/cel.ts';

/** Per-query state. `memo` holds FINAL results; `stack` maps a currently-resolving key to the depth at
 * which it became pending (for cycle detection); `steps` counts resolutions against the work budget.
 * Created fresh per top-level query, so nothing leaks between queries. */
export interface QueryState {
  readonly memo: Map<string, boolean>;
  readonly stack: Map<string, number>;
  /** Resolutions performed so far — checked against `ctx.maxSteps` (§9.7). Mutable by design. */
  steps: number;
}
export const newQueryState = (): QueryState => ({ memo: new Map(), stack: new Map(), steps: 0 });

/** A resolved node: its value, plus `lowlink` — the min depth of any still-pending node its subtree
 * referenced (∞ if none). `lowlink < depth` ⇒ provisional (sits on a cycle closed by an ancestor) ⇒ not
 * cacheable; otherwise final. */
interface Resolved {
  readonly value: boolean;
  readonly lowlink: number;
}
const FINAL = Number.POSITIVE_INFINITY;
const final = (value: boolean): Resolved => ({ value, lowlink: FINAL });

const memoKey = (object: ObjectRef, relation: string, subject: Subject): string =>
  `${serializeObjectRef(object)}#${relation}@${serializeSubject(subject)}`;

export function check(
  ctx: EvalCtx,
  request: { object: ObjectRef; relation: string; subject: Subject },
): Promise<boolean> {
  return resolveCheck(ctx, request.object, request.relation, request.subject, newQueryState(), 0);
}

/** Exposed for listObjects (§3.6c) so it shares one resolution path with `check`. Returns just the value;
 * the cycle bookkeeping is internal. */
export function resolveCheck(
  ctx: EvalCtx,
  object: ObjectRef,
  relation: string,
  subject: Subject,
  state: QueryState,
  depth: number,
): Promise<boolean> {
  return resolve(ctx, object, relation, subject, state, depth).then((r) => r.value);
}

async function resolve(
  ctx: EvalCtx,
  object: ObjectRef,
  relation: string,
  subject: Subject,
  state: QueryState,
  depth: number,
): Promise<Resolved> {
  if (depth > ctx.maxDepth) {
    throw new EvalError('max_depth_exceeded', `resolution exceeded depth ${ctx.maxDepth}`);
  }
  // The WORK fence (§9.7), independent of the depth fence above: depth bounds how far one path goes, this
  // bounds how many paths are walked. Needed because §9.3a suppresses memoization for every node whose
  // subtree touches an open cycle, so a cyclic tuple graph re-explores subtrees exponentially in the cycle
  // length. Shares `max_depth_exceeded` — the closed category for "resolution fenced, no answer" — since
  // both fences are the same observable outcome to a caller.
  if (++state.steps > ctx.maxSteps) {
    throw new EvalError('max_depth_exceeded', `resolution exceeded ${ctx.maxSteps} steps`);
  }
  const def = relationDef(ctx.model, object.type, relation);
  if (!def.ok) throw new EvalError(def.error.category, def.error.message);

  const key = memoKey(object, relation, subject);
  const cached = state.memo.get(key);
  if (cached !== undefined) {
    trace(ctx, object, relation, subject, depth, 'memo-hit', cached);
    return final(cached);
  }
  const pendingDepth = state.stack.get(key);
  if (pendingDepth !== undefined) {
    trace(ctx, object, relation, subject, depth, 'cycle', false);
    return { value: false, lowlink: pendingDepth }; // cut the cycle; provisional up to `pendingDepth`
  }

  state.stack.set(key, depth);
  const res = await evalNode(ctx, def.value.rewrite, object, relation, subject, state, depth);
  state.stack.delete(key);
  if (res.lowlink >= depth) state.memo.set(key, res.value); // final ⇒ no enclosing open cycle (§9.3a)
  trace(ctx, object, relation, subject, depth, 'resolve', res.value);
  return res;
}

function trace(
  ctx: EvalCtx,
  object: ObjectRef,
  relation: string,
  subject: Subject,
  depth: number,
  kind: TraceKind,
  result: boolean,
): void {
  ctx.tracer?.record({
    object: serializeObjectRef(object),
    relation,
    subject: serializeSubject(subject),
    depth,
    kind,
    result,
  });
}

function evalNode(
  ctx: EvalCtx,
  node: RewriteExpr,
  object: ObjectRef,
  ownerRelation: string,
  subject: Subject,
  state: QueryState,
  depth: number,
): Promise<Resolved> {
  return match(node)
    .with({ kind: 'this' }, () =>
      grantedDirectly(ctx, object, ownerRelation, subject, state, depth),
    )
    .with({ kind: 'computed' }, (c) => resolve(ctx, object, c.relation, subject, state, depth + 1))
    .with({ kind: 'union' }, (u) =>
      anyOf(u.children, (c) => evalNode(ctx, c, object, ownerRelation, subject, state, depth)),
    )
    .with({ kind: 'intersection' }, (i) =>
      allOf(i.children, (c) => evalNode(ctx, c, object, ownerRelation, subject, state, depth)),
    )
    .with({ kind: 'exclusion' }, async (e) => {
      const base = await evalNode(ctx, e.base, object, ownerRelation, subject, state, depth);
      if (!base.value) return { value: false, lowlink: base.lowlink };
      const sub = await evalNode(ctx, e.subtract, object, ownerRelation, subject, state, depth);
      return { value: !sub.value, lowlink: Math.min(base.lowlink, sub.lowlink) };
    })
    .with({ kind: 'tupleToUserset' }, (t) =>
      resolveTtu(ctx, object, t.tupleset, t.computedRelation, subject, state, depth),
    )
    .exhaustive();
}

/**
 * Resolve a tuple-to-userset arrow (C9+): read the `tupleset` relation's directly-stored tuples on
 * this object — each subject is a parent OBJECT — then resolve `computedRelation` on each parent (a
 * hop, depth+1, through the same memo/cycle/depth machinery). True if any parent grants. The tupleset
 * is read raw (OpenFGA requires it to be a directly-assignable relation), not recursively evaluated.
 */
async function resolveTtu(
  ctx: EvalCtx,
  object: ObjectRef,
  tupleset: string,
  computedRelation: string,
  subject: Subject,
  state: QueryState,
  depth: number,
): Promise<Resolved> {
  // The tupleset relation's CURRENT type restrictions (matrix §8.8): a parent tuple pointing to a type the
  // tupleset no longer allows (narrowed by model evolution) is orphaned and must be ignored, exactly as
  // `grantedDirectly` ignores orphaned direct/userset tuples. The tupleset read was previously raw — an
  // over-grant (§9.18, corpus-found `ttu_multiple_parents`).
  const tuplesetDef = relationDef(ctx.model, object.type, tupleset);
  const tuplesetTypes = tuplesetDef.ok ? tuplesetDef.value.assignableTypes : [];
  let lowlink = FINAL;
  for (const parent of await ctx.store.subjectsFor(object, tupleset)) {
    if (parent.kind !== 'direct') continue; // a tupleset user is a concrete parent object
    if (!assignableAllows(tuplesetTypes, parent)) continue; // orphaned by tupleset model-evolution
    // The computed relation may not be defined on this parent's TYPE — a mixed-type tupleset
    // (`parent: [folder, document]` where only `folder` has the relation), or a type/relation dropped by
    // model evolution. OpenFGA treats such a path as contributing NOTHING (falsy), never an error — so
    // skip it rather than letting `resolve` throw `relation_not_found` (§9.18, corpus-found).
    if (!relationDef(ctx.model, parent.type, computedRelation).ok) continue;
    const r = await resolve(
      ctx,
      { type: parent.type, id: parent.id },
      computedRelation,
      subject,
      state,
      depth + 1,
    );
    lowlink = Math.min(lowlink, r.lowlink);
    if (r.value) return { value: true, lowlink };
  }
  return { value: false, lowlink };
}

/**
 * Does a stored subject still satisfy the relation's CURRENT type restrictions? Tuples are validated at
 * write time, but a model can EVOLVE (a new version narrows `assignableTypes`) while old tuples persist —
 * OpenFGA then ignores the now-orphaned tuple ("prior type restrictions ignored"). So `this` resolution
 * filters every stored subject against the live `assignableTypes` before it can grant.
 */
function assignableAllows(assignable: readonly TypeRestriction[], stored: Subject): boolean {
  return assignable.some((restriction) =>
    match([restriction, stored] as const)
      .with([{ kind: 'type' }, { kind: 'direct' }], ([r, s]) => r.type === s.type)
      .with([{ kind: 'wildcard' }, { kind: 'wildcard' }], ([r, s]) => r.type === s.type)
      .with(
        [{ kind: 'userset' }, { kind: 'userset' }],
        ([r, s]) => r.type === s.type && r.relation === s.relation,
      )
      .otherwise(() => false),
  );
}

/** Resolve a `this` node: a stored tuple grants directly, via a typed wildcard, or via a userset member. */
async function grantedDirectly(
  ctx: EvalCtx,
  object: ObjectRef,
  relation: string,
  subject: Subject,
  state: QueryState,
  depth: number,
): Promise<Resolved> {
  const def = relationDef(ctx.model, object.type, relation);
  const assignable = def.ok ? def.value.assignableTypes : [];
  // §15.5: only read tuple conditions when the model marks some restriction `[<type> with <cond>]` — the
  // unconditioned path never calls `conditionFor`, so it is byte-identical (and zero extra store reads).
  const mayBeConditioned = assignable.some((r) => r.condition !== undefined);
  let lowlink = FINAL;
  for (const stored of await ctx.store.subjectsFor(object, relation)) {
    if (!assignableAllows(assignable, stored)) continue; // orphaned by model evolution — ignore
    // A conditioned tuple grants only if its CEL condition holds: true → consider it; false → skip the tuple;
    // a CEL error (missing/invalid param, type error) ABORTS with `condition_error` (OpenFGA code 2000).
    if (mayBeConditioned && !(await conditionHolds(ctx, object, relation, stored))) continue;
    if (subjectsEqual(stored, subject)) return { value: true, lowlink }; // exact direct match
    const r = await match(stored)
      .with({ kind: 'direct' }, () => Promise.resolve(final(false))) // handled by exact-match above
      .with({ kind: 'wildcard' }, (w) => Promise.resolve(final(w.type === subject.type)))
      .with({ kind: 'userset' }, (u) =>
        resolve(ctx, { type: u.type, id: u.id }, u.relation, subject, state, depth + 1),
      )
      .exhaustive();
    lowlink = Math.min(lowlink, r.lowlink);
    if (r.value) return { value: true, lowlink };
  }
  return { value: false, lowlink };
}

/**
 * Does the tuple `object#relation@stored`'s condition (§15) hold for this request? `true` if the tuple has no
 * condition (the common case once `mayBeConditioned` gated us here). Otherwise evaluate the named condition's
 * pre-parsed AST against the tuple's write-time baked context layered OVER the request context (the BAKED
 * value wins on a key clash — OpenFGA semantics, verified live §15.6). A CEL evaluation error (missing/invalid
 * param, type error, div-by-zero) throws `condition_error`; the caller never silently grants.
 */
async function conditionHolds(
  ctx: EvalCtx,
  object: ObjectRef,
  relation: string,
  stored: Subject,
): Promise<boolean> {
  const tupleCond = await ctx.store.conditionFor(object, relation, stored);
  if (tupleCond === undefined) return true;
  const def = ctx.model.conditions.get(tupleCond.name);
  if (def === undefined) {
    // A tuple naming a condition the model doesn't declare — a data/model mismatch; fail-closed (not a grant).
    throw new EvalError(
      'condition_error',
      `tuple references undeclared condition "${tupleCond.name}"`,
    );
  }
  const result = evalCondition(def.ast, def.parameters, mergeContext(tupleCond, ctx.context));
  if (!result.ok) throw new EvalError('condition_error', result.error);
  return result.value;
}

/** The request context with the tuple's write-time baked context layered ON TOP — the BAKED value wins on a
 * key clash; the request only fills keys the tuple did not freeze (OpenFGA semantics, verified live §15.6). */
function mergeContext(tupleCond: TupleCondition, request: CelContext | undefined): CelContext {
  if (tupleCond.context === undefined) return request ?? EMPTY_CONTEXT;
  const merged = new Map<string, unknown>(request ?? []);
  for (const [k, v] of Object.entries(tupleCond.context)) merged.set(k, v);
  return merged;
}

const EMPTY_CONTEXT: CelContext = new Map();

async function anyOf<T>(
  items: readonly T[],
  pred: (item: T) => Promise<Resolved>,
): Promise<Resolved> {
  let lowlink = FINAL;
  for (const item of items) {
    const r = await pred(item);
    lowlink = Math.min(lowlink, r.lowlink);
    if (r.value) return { value: true, lowlink };
  }
  return { value: false, lowlink };
}

async function allOf<T>(
  items: readonly T[],
  pred: (item: T) => Promise<Resolved>,
): Promise<Resolved> {
  let lowlink = FINAL;
  for (const item of items) {
    const r = await pred(item);
    lowlink = Math.min(lowlink, r.lowlink);
    if (!r.value) return { value: false, lowlink };
  }
  return { value: true, lowlink };
}
