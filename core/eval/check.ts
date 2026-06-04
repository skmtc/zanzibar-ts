// `check` (forward resolution) — the secret-weapon path (CHECKLIST §3.4/§3.5/§3.6a). Walks the
// relation's rewrite tree depth-first, composing the set operators (§3.4) over the traversal
// mechanics (§3.5): a per-query memo keyed by `(object, relation, subject)`, cycle fencing via an
// in-progress sentinel on that key, and a depth counter incremented on computed/userset hops.
// Resolution errors are thrown (`EvalError`) and caught at the engine/driver boundary.

import { match } from 'ts-pattern';
import type { ObjectRef, Subject } from '@/tuple/types.ts';
import { serializeObjectRef, serializeSubject, subjectsEqual } from '@/tuple/tuple.ts';
import type { RewriteExpr } from '@/model/types.ts';
import { relationDef } from '@/model/query.ts';
import { EvalError } from '@/eval/errors.ts';
import type { EvalCtx } from '@/eval/context.ts';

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
  if (cached === 'pending') return Promise.resolve(false); // cycle — fenced, terminate
  if (typeof cached === 'boolean') return Promise.resolve(cached);
  memo.set(key, 'pending');

  return evalNode(ctx, def.value.rewrite, object, relation, subject, memo, depth).then((result) => {
    memo.set(key, result);
    return result;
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
    .with({ kind: 'tupleToUserset' }, (): Promise<boolean> => {
      throw new EvalError('unsupported', 'tuple-to-userset (C9+) is Phase 4');
    })
    .exhaustive();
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
  for (const stored of await ctx.store.subjectsFor(object, relation)) {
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
