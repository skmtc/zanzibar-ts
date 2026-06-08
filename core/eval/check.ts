// `check` (forward resolution) — the secret-weapon path (CHECKLIST §3.4/§3.5/§3.6a). Walks the
// relation's rewrite tree depth-first, composing the set operators (§3.4) over the traversal
// mechanics (§3.5): a per-query memo keyed by `(object, relation, subject)`, cycle fencing via an
// in-progress sentinel on that key, and a depth counter incremented on computed/userset hops.
// Resolution errors are thrown (`EvalError`) and caught at the engine/driver boundary.

import { match } from 'ts-pattern';
import type { ObjectRef, Subject } from '@/tuple/types.ts';
import { serializeObjectRef, serializeSubject, subjectsEqual } from '@/tuple/tuple.ts';
import type { RewriteExpr, TypeRestriction } from '@/model/types.ts';
import { relationDef } from '@/model/query.ts';
import { EvalError } from '@/eval/errors.ts';
import type { EvalCtx } from '@/eval/context.ts';
import type { TraceKind } from '@/eval/trace.ts';

/** `(object, relation, subject) → resolved | in-progress`. Per-query: created fresh per top-level call. */
type Memo = Map<string, boolean | 'pending'>;

const memoKey = (object: ObjectRef, relation: string, subject: Subject): string =>
  `${serializeObjectRef(object)}#${relation}@${serializeSubject(subject)}`;

export function check(
  ctx: EvalCtx,
  request: { object: ObjectRef; relation: string; subject: Subject },
): Promise<boolean> {
  return resolveCheck(ctx, request.object, request.relation, request.subject, new Map(), 0);
}

/** Exposed for listObjects (§3.6c) so it shares one resolution path with `check`. */
export function resolveCheck(
  ctx: EvalCtx,
  object: ObjectRef,
  relation: string,
  subject: Subject,
  memo: Memo,
  depth: number,
): Promise<boolean> {
  if (depth > ctx.maxDepth) {
    throw new EvalError('max_depth_exceeded', `resolution exceeded depth ${ctx.maxDepth}`);
  }
  const def = relationDef(ctx.model, object.type, relation);
  if (!def.ok) throw new EvalError(def.error.category, def.error.message);

  const key = memoKey(object, relation, subject);
  const cached = memo.get(key);
  if (cached === 'pending') {
    trace(ctx, object, relation, subject, depth, 'cycle', false);
    return Promise.resolve(false); // cycle — fenced, terminate
  }
  if (typeof cached === 'boolean') {
    trace(ctx, object, relation, subject, depth, 'memo-hit', cached);
    return Promise.resolve(cached);
  }
  memo.set(key, 'pending');

  return evalNode(ctx, def.value.rewrite, object, relation, subject, memo, depth).then((result) => {
    memo.set(key, result);
    trace(ctx, object, relation, subject, depth, 'resolve', result);
    return result;
  });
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
  memo: Memo,
  depth: number,
): Promise<boolean> {
  return match(node)
    .with(
      { kind: 'this' },
      () => grantedDirectly(ctx, object, ownerRelation, subject, memo, depth),
    )
    .with(
      { kind: 'computed' },
      (c) => resolveCheck(ctx, object, c.relation, subject, memo, depth + 1),
    )
    .with(
      { kind: 'union' },
      (u) =>
        anyOf(u.children, (c) => evalNode(ctx, c, object, ownerRelation, subject, memo, depth)),
    )
    .with(
      { kind: 'intersection' },
      (i) =>
        allOf(i.children, (c) => evalNode(ctx, c, object, ownerRelation, subject, memo, depth)),
    )
    .with({ kind: 'exclusion' }, async (e) => {
      const base = await evalNode(ctx, e.base, object, ownerRelation, subject, memo, depth);
      if (!base) return false;
      return !(await evalNode(ctx, e.subtract, object, ownerRelation, subject, memo, depth));
    })
    .with(
      { kind: 'tupleToUserset' },
      (t) => resolveTtu(ctx, object, t.tupleset, t.computedRelation, subject, memo, depth),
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
  memo: Memo,
  depth: number,
): Promise<boolean> {
  for (const parent of await ctx.store.subjectsFor(object, tupleset)) {
    if (parent.kind !== 'direct') continue; // a tupleset user is a concrete parent object
    const parentObject = { type: parent.type, id: parent.id };
    if (await resolveCheck(ctx, parentObject, computedRelation, subject, memo, depth + 1)) {
      return true;
    }
  }
  return false;
}

/**
 * Does a stored subject still satisfy the relation's CURRENT type restrictions? Tuples are validated at
 * write time, but a model can EVOLVE (a new version narrows `assignableTypes`) while old tuples persist —
 * OpenFGA then ignores the now-orphaned tuple ("prior type restrictions ignored"). So `this` resolution
 * filters every stored subject against the live `assignableTypes` before it can grant.
 */
function assignableAllows(
  assignable: readonly TypeRestriction[],
  stored: Subject,
): boolean {
  return assignable.some((restriction) =>
    match([restriction, stored] as const)
      .with(
        [{ kind: 'type' }, { kind: 'direct' }],
        ([r, s]) => r.type === s.type,
      )
      .with(
        [{ kind: 'wildcard' }, { kind: 'wildcard' }],
        ([r, s]) => r.type === s.type,
      )
      .with(
        [{ kind: 'userset' }, { kind: 'userset' }],
        ([r, s]) => r.type === s.type && r.relation === s.relation,
      )
      .otherwise(() => false)
  );
}

/** Resolve a `this` node: a stored tuple grants directly, via a typed wildcard, or via a userset member. */
async function grantedDirectly(
  ctx: EvalCtx,
  object: ObjectRef,
  relation: string,
  subject: Subject,
  memo: Memo,
  depth: number,
): Promise<boolean> {
  const def = relationDef(ctx.model, object.type, relation);
  const assignable = def.ok ? def.value.assignableTypes : [];
  for (const stored of await ctx.store.subjectsFor(object, relation)) {
    if (!assignableAllows(assignable, stored)) continue; // orphaned by model evolution — ignore
    if (subjectsEqual(stored, subject)) return true; // exact direct match
    const granted = await match(stored)
      .with({ kind: 'direct' }, () => Promise.resolve(false)) // handled by exact-match above
      .with({ kind: 'wildcard' }, (w) => Promise.resolve(w.type === subject.type))
      .with(
        { kind: 'userset' },
        (u) => resolveCheck(ctx, { type: u.type, id: u.id }, u.relation, subject, memo, depth + 1),
      )
      .exhaustive();
    if (granted) return true;
  }
  return false;
}

async function anyOf<T>(
  items: readonly T[],
  pred: (item: T) => Promise<boolean>,
): Promise<boolean> {
  for (const item of items) if (await pred(item)) return true;
  return false;
}

async function allOf<T>(
  items: readonly T[],
  pred: (item: T) => Promise<boolean>,
): Promise<boolean> {
  for (const item of items) if (!(await pred(item))) return false;
  return true;
}
