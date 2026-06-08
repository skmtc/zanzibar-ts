// Brute-force reference evaluator (CHECKLIST §1.4). Interprets OpenFGA JSON DIRECTLY and naively —
// no clever caching beyond a per-query memo for diamond correctness + cycle termination. Trustworthy
// by inspection; it is the in-process oracle the real engine is property-tested against. Independent
// of @zts/core (honest-oracle boundary). C1–C8 only; tuple-to-userset is Phase 4.

import { match, P } from 'ts-pattern';
import type {
  OpenFgaJsonModel,
  OpenFgaRelationReference,
  OpenFgaUserset,
} from '@/ir/openfga-model.ts';
import type { ExpandTree, Subject, SubjectString } from '@/ir/types.ts';
import type { ErrorCategory } from '@/normalize/errors.ts';
import { parseObject, parseSubject } from '@/ir/subject.ts';
import { sortUnique } from '@/normalize/order.ts';
import type { ReferenceStore } from '@/reference/store.ts';

/** Thrown for evaluation errors; the driver maps `category` into the tri-state `error`. */
export class ReferenceEvalError extends Error {
  readonly category: ErrorCategory;
  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.name = 'ReferenceEvalError';
    this.category = category;
  }
}

/** A relation carries BOTH its rewrite and its current type restrictions — the latter is enforced at
 * read time (matrix §8.8) so tuples orphaned by model evolution are ignored, matching OpenFGA. */
export interface ReferenceRelation {
  readonly rewrite: OpenFgaUserset;
  readonly assignable: readonly OpenFgaRelationReference[];
}

export type ReferenceModel = ReadonlyMap<string, ReadonlyMap<string, ReferenceRelation>>;

export function buildReferenceModel(json: OpenFgaJsonModel): ReferenceModel {
  const model = new Map<string, Map<string, ReferenceRelation>>();
  for (const def of json.type_definitions) {
    const relations = new Map<string, ReferenceRelation>();
    const meta = def.metadata?.relations ?? {};
    for (const [name, userset] of Object.entries(def.relations ?? {})) {
      relations.set(name, {
        rewrite: userset,
        assignable: meta[name]?.directly_related_user_types ?? [],
      });
    }
    model.set(def.type, relations);
  }
  return model;
}

/** Does a stored subject still satisfy the relation's CURRENT type restrictions (matrix §8.8)? An
 * `OpenFgaRelationReference` is a direct type (`{type}`), a userset (`{type, relation}`), or a typed
 * wildcard (`{type, wildcard:{}}`) — distinguished by which fields are present. */
function referenceAllows(
  assignable: readonly OpenFgaRelationReference[],
  stored: Subject,
): boolean {
  return assignable.some((r) =>
    match(stored)
      .with(
        { kind: 'direct' },
        (s) => r.relation === undefined && r.wildcard === undefined && r.type === s.type,
      )
      .with({ kind: 'wildcard' }, (s) => r.wildcard !== undefined && r.type === s.type)
      .with({ kind: 'userset' }, (s) => r.relation === s.relation && r.type === s.type)
      .exhaustive()
  );
}

interface EvalCtx {
  readonly model: ReferenceModel;
  readonly store: ReferenceStore;
}

function objectType(object: string): string {
  const parsed = parseObject(object);
  if (!parsed.ok) throw new ReferenceEvalError('validation', parsed.error);
  return parsed.value.type;
}

function relationDef(model: ReferenceModel, object: string, relation: string): ReferenceRelation {
  const type = objectType(object);
  const relations = model.get(type);
  if (relations === undefined) {
    throw new ReferenceEvalError('type_not_found', `type "${type}" is not defined`);
  }
  const def = relations.get(relation);
  if (def === undefined) {
    throw new ReferenceEvalError(
      'relation_not_found',
      `relation "${relation}" not on type "${type}"`,
    );
  }
  return def;
}

type Memo = Map<string, boolean | 'pending'>;

export function check(
  ctx: EvalCtx,
  request: { object: string; relation: string; subject: SubjectString },
): boolean {
  return resolveCheck(ctx, request.object, request.relation, request.subject, new Map());
}

function resolveCheck(
  ctx: EvalCtx,
  object: string,
  relation: string,
  subject: SubjectString,
  memo: Memo,
): boolean {
  const { rewrite } = relationDef(ctx.model, object, relation);
  const key = `${object}#${relation}@${subject}`;
  const cached = memo.get(key);
  if (cached === 'pending') return false; // cycle — fenced; just terminate
  if (typeof cached === 'boolean') return cached;
  memo.set(key, 'pending');
  const result = evalNode(ctx, rewrite, object, relation, subject, memo);
  memo.set(key, result);
  return result;
}

function evalNode(
  ctx: EvalCtx,
  node: OpenFgaUserset,
  object: string,
  ownerRelation: string,
  subject: SubjectString,
  memo: Memo,
): boolean {
  return match(node)
    .with({ this: P._ }, () => grantedDirectly(ctx, object, ownerRelation, subject, memo))
    .with(
      { computedUserset: P.select() },
      (cu) => resolveCheck(ctx, object, cu.relation, subject, memo),
    )
    .with(
      { union: P.select() },
      (u) => u.child.some((c) => evalNode(ctx, c, object, ownerRelation, subject, memo)),
    )
    .with(
      { intersection: P.select() },
      (i) => i.child.every((c) => evalNode(ctx, c, object, ownerRelation, subject, memo)),
    )
    .with(
      { difference: P.select() },
      (d) =>
        evalNode(ctx, d.base, object, ownerRelation, subject, memo) &&
        !evalNode(ctx, d.subtract, object, ownerRelation, subject, memo),
    )
    .with(
      { tupleToUserset: P.select() },
      (ttu) =>
        grantedViaArrow(
          ctx,
          object,
          ttu.tupleset.relation,
          ttu.computedUserset.relation,
          subject,
          memo,
        ),
    )
    .exhaustive();
}

/**
 * Resolve a tuple-to-userset arrow (C9+): the `tupleset` relation's stored tuples on `object` name
 * parent objects; the arrow is granted iff `computedUserset` resolves on any of them for `subject`.
 * The tupleset is read directly (OpenFGA requires it to be a directly-assignable relation).
 */
function grantedViaArrow(
  ctx: EvalCtx,
  object: string,
  tupleset: string,
  computedRelation: string,
  subject: SubjectString,
  memo: Memo,
): boolean {
  for (const stored of ctx.store.subjectsFor(object, tupleset)) {
    const parsed = parseSubject(stored);
    if (!parsed.ok || parsed.value.kind !== 'direct') continue; // a tupleset user is a parent object
    const parentObject = `${parsed.value.type}:${parsed.value.id}`;
    if (resolveCheck(ctx, parentObject, computedRelation, subject, memo)) return true;
  }
  return false;
}

/** Resolve a `this` node: a stored tuple grants directly, via wildcard, or via a userset member. */
function grantedDirectly(
  ctx: EvalCtx,
  object: string,
  relation: string,
  subject: SubjectString,
  memo: Memo,
): boolean {
  const query = parseSubject(subject);
  const { assignable } = relationDef(ctx.model, object, relation);
  for (const stored of ctx.store.subjectsFor(object, relation)) {
    const parsed = parseSubject(stored);
    if (!parsed.ok) continue;
    if (!referenceAllows(assignable, parsed.value)) continue; // orphaned by model evolution — ignore
    if (stored === subject) return true; // exact direct match
    const granted = match(parsed.value)
      .with({ kind: 'direct' }, () => false) // already handled by the exact-match check
      .with({ kind: 'wildcard' }, (w) => query.ok && query.value.type === w.type)
      .with(
        { kind: 'userset' },
        (u) => resolveCheck(ctx, `${u.type}:${u.id}`, u.relation, subject, memo),
      )
      .exhaustive();
    if (granted) return true;
  }
  return false;
}

export function expand(ctx: EvalCtx, request: { object: string; relation: string }): ExpandTree {
  const { rewrite } = relationDef(ctx.model, request.object, request.relation);
  return expandNode(ctx, rewrite, request.object, request.relation);
}

// SHALLOW (matches OpenFGA): computed/TTU become pointer leaves; no recursion, no cycle guard needed.
function expandNode(
  ctx: EvalCtx,
  node: OpenFgaUserset,
  object: string,
  ownerRelation: string,
): ExpandTree {
  return match(node)
    .with({ this: P._ }, (): ExpandTree => ({
      kind: 'leaf-users',
      users: sortUnique([...ctx.store.subjectsFor(object, ownerRelation)]),
    }))
    .with({ computedUserset: P.select() }, (cu): ExpandTree => ({
      kind: 'leaf-computed',
      userset: `${object}#${cu.relation}`,
    }))
    .with({ union: P.select() }, (u): ExpandTree => ({
      kind: 'union',
      children: u.child.map((c) => expandNode(ctx, c, object, ownerRelation)),
    }))
    .with({ intersection: P.select() }, (i): ExpandTree => ({
      kind: 'intersection',
      children: i.child.map((c) => expandNode(ctx, c, object, ownerRelation)),
    }))
    .with({ difference: P.select() }, (d): ExpandTree => ({
      kind: 'exclusion',
      base: expandNode(ctx, d.base, object, ownerRelation),
      subtract: expandNode(ctx, d.subtract, object, ownerRelation),
    }))
    .with({ tupleToUserset: P.select() }, (t): ExpandTree => ({
      kind: 'leaf-ttu',
      tupleset: t.tupleset.relation,
      computed: t.computedUserset.relation,
    }))
    .exhaustive();
}

export function listObjects(
  ctx: EvalCtx,
  request: { subject: SubjectString; type: string; relation: string },
): readonly string[] {
  const matched: string[] = [];
  for (const object of ctx.store.objectsOfType(request.type)) {
    if (resolveCheck(ctx, object, request.relation, request.subject, new Map())) {
      matched.push(object);
    }
  }
  return sortUnique(matched);
}
