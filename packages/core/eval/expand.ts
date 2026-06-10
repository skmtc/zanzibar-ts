// `expand` (structural tree) — CHECKLIST §3.6b. Mirrors OpenFGA's shallow `Expand`: `this` becomes a
// `leaf-users` of the directly-stored subjects; computed usersets and TTUs are pointer leaves (NOT
// recursed); set operators recurse structurally. The canonicalizer (sort children / leaf users) is
// applied at compare time by the conformance side; here we just build the tree.

import { match } from 'ts-pattern';
import type { ExpandTree } from '@zanzibar-ts/model/expand-tree';
import type { ObjectRef } from '#tuple/types.ts';
import type { RewriteExpr } from '#model/types.ts';
import { serializeObjectRef, serializeSubject } from '#tuple/tuple.ts';
import { relationDef } from '#model/query.ts';
import { sortUnique } from '#order.ts';
import { EvalError } from '#eval/errors.ts';
import type { EvalCtx } from '#eval/context.ts';

export function expand(
  ctx: EvalCtx,
  request: { object: ObjectRef; relation: string },
): Promise<ExpandTree> {
  const def = relationDef(ctx.model, request.object.type, request.relation);
  if (!def.ok) throw new EvalError(def.error.category, def.error.message);
  return expandNode(ctx, def.value.rewrite, request.object, request.relation);
}

async function expandNode(
  ctx: EvalCtx,
  node: RewriteExpr,
  object: ObjectRef,
  ownerRelation: string,
): Promise<ExpandTree> {
  return await match(node)
    .with(
      { kind: 'this' },
      async (): Promise<ExpandTree> => ({
        kind: 'leaf-users',
        users: sortUnique(
          (await ctx.store.subjectsFor(object, ownerRelation)).map(serializeSubject),
        ),
      }),
    )
    .with(
      { kind: 'computed' },
      (c): ExpandTree => ({
        kind: 'leaf-computed',
        userset: `${serializeObjectRef(object)}#${c.relation}`,
      }),
    )
    .with(
      { kind: 'tupleToUserset' },
      (t): ExpandTree => ({
        kind: 'leaf-ttu',
        tupleset: t.tupleset,
        computed: t.computedRelation,
      }),
    )
    .with(
      { kind: 'union' },
      async (u): Promise<ExpandTree> => ({
        kind: 'union',
        children: await Promise.all(
          u.children.map((c) => expandNode(ctx, c, object, ownerRelation)),
        ),
      }),
    )
    .with(
      { kind: 'intersection' },
      async (i): Promise<ExpandTree> => ({
        kind: 'intersection',
        children: await Promise.all(
          i.children.map((c) => expandNode(ctx, c, object, ownerRelation)),
        ),
      }),
    )
    .with(
      { kind: 'exclusion' },
      async (e): Promise<ExpandTree> => ({
        kind: 'exclusion',
        base: await expandNode(ctx, e.base, object, ownerRelation),
        subtract: await expandNode(ctx, e.subtract, object, ownerRelation),
      }),
    )
    .exhaustive();
}
