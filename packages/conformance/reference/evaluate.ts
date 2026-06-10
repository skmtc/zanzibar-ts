// Brute-force reference evaluator (CHECKLIST §1.4). Interprets OpenFGA JSON DIRECTLY and naively —
// no clever caching beyond a per-query memo for diamond correctness + cycle termination. Trustworthy
// by inspection; it is the in-process oracle the real engine is property-tested against. Independent
// of @zanzibar-ts/core (honest-oracle boundary). C1–C8 only; tuple-to-userset is Phase 4.

import { match, P } from 'ts-pattern';
import type {
  OpenFgaJsonModel,
  OpenFgaRelationReference,
  OpenFgaUserset,
} from '#ir/openfga-model.ts';
import type { ExpandTree, Subject, SubjectString } from '#ir/types.ts';
import type { ErrorCategory } from '#normalize/errors.ts';
import { parseObject, parseSubject } from '#ir/subject.ts';
import { sortUnique } from '#normalize/order.ts';
import type { ReferenceStore } from '#reference/store.ts';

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
      .exhaustive(),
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

// Per-query state. `memo` holds FINAL results; `stack` maps a currently-resolving key to the depth at
// which it became pending. A result is cached only when it does not depend on a still-open cycle — see
// `lowlink` (the brute-force analogue of `core/eval/check.ts`'s §9.3a fix, kept in lockstep so the honest
// oracle is correct on recursion+negation, not just the engine).
interface State {
  readonly memo: Map<string, boolean>;
  readonly stack: Map<string, number>;
}
const newState = (): State => ({ memo: new Map(), stack: new Map() });

interface Resolved {
  readonly value: boolean;
  readonly lowlink: number; // min depth of any still-pending node the subtree referenced (∞ = none)
}
const FINAL = Number.POSITIVE_INFINITY;
const final = (value: boolean): Resolved => ({ value, lowlink: FINAL });

export function check(
  ctx: EvalCtx,
  request: { object: string; relation: string; subject: SubjectString },
): boolean {
  return resolve(ctx, request.object, request.relation, request.subject, newState(), 0).value;
}

function resolve(
  ctx: EvalCtx,
  object: string,
  relation: string,
  subject: SubjectString,
  state: State,
  depth: number,
): Resolved {
  const { rewrite } = relationDef(ctx.model, object, relation);
  const key = `${object}#${relation}@${subject}`;
  const cached = state.memo.get(key);
  if (cached !== undefined) return final(cached);
  const pendingDepth = state.stack.get(key);
  if (pendingDepth !== undefined) return { value: false, lowlink: pendingDepth }; // cut the cycle
  state.stack.set(key, depth);
  const res = evalNode(ctx, rewrite, object, relation, subject, state, depth);
  state.stack.delete(key);
  if (res.lowlink >= depth) state.memo.set(key, res.value); // final ⇒ no enclosing open cycle (§9.3a)
  return res;
}

function evalNode(
  ctx: EvalCtx,
  node: OpenFgaUserset,
  object: string,
  ownerRelation: string,
  subject: SubjectString,
  state: State,
  depth: number,
): Resolved {
  return match(node)
    .with({ this: P._ }, () => grantedDirectly(ctx, object, ownerRelation, subject, state, depth))
    .with({ computedUserset: P.select() }, (cu) =>
      resolve(ctx, object, cu.relation, subject, state, depth + 1),
    )
    .with({ union: P.select() }, (u) =>
      anyOf(u.child, (c) => evalNode(ctx, c, object, ownerRelation, subject, state, depth)),
    )
    .with({ intersection: P.select() }, (i) =>
      allOf(i.child, (c) => evalNode(ctx, c, object, ownerRelation, subject, state, depth)),
    )
    .with({ difference: P.select() }, (d) => {
      const base = evalNode(ctx, d.base, object, ownerRelation, subject, state, depth);
      if (!base.value) return { value: false, lowlink: base.lowlink };
      const sub = evalNode(ctx, d.subtract, object, ownerRelation, subject, state, depth);
      return { value: !sub.value, lowlink: Math.min(base.lowlink, sub.lowlink) };
    })
    .with({ tupleToUserset: P.select() }, (ttu) =>
      grantedViaArrow(
        ctx,
        object,
        ttu.tupleset.relation,
        ttu.computedUserset.relation,
        subject,
        state,
        depth,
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
  state: State,
  depth: number,
): Resolved {
  // The tupleset relation's CURRENT type restrictions (matrix §8.8): a parent pointing to a type the
  // tupleset no longer allows (narrowed by model evolution) is orphaned and ignored, exactly as
  // `grantedDirectly` ignores orphaned tuples. Previously the tupleset read was raw — an over-grant
  // (§9.18, corpus-found `ttu_multiple_parents`).
  const tuplesetAssignable = ctx.model.get(objectType(object))?.get(tupleset)?.assignable ?? [];
  let lowlink = FINAL;
  for (const stored of ctx.store.subjectsFor(object, tupleset)) {
    const parsed = parseSubject(stored);
    if (!parsed.ok || parsed.value.kind !== 'direct') continue; // a tupleset user is a parent object
    if (!referenceAllows(tuplesetAssignable, parsed.value)) continue; // orphaned by tupleset evolution
    // The computed relation may not be defined on this parent's TYPE — a mixed-type tupleset, or a
    // type/relation dropped by model evolution. OpenFGA treats such a path as contributing NOTHING
    // (falsy), never an error — so skip it rather than letting `resolve` throw (§9.18, corpus-found).
    if (!(ctx.model.get(parsed.value.type)?.has(computedRelation) ?? false)) continue;
    const parentObject = `${parsed.value.type}:${parsed.value.id}`;
    const r = resolve(ctx, parentObject, computedRelation, subject, state, depth + 1);
    lowlink = Math.min(lowlink, r.lowlink);
    if (r.value) return { value: true, lowlink };
  }
  return { value: false, lowlink };
}

/** Resolve a `this` node: a stored tuple grants directly, via wildcard, or via a userset member. */
function grantedDirectly(
  ctx: EvalCtx,
  object: string,
  relation: string,
  subject: SubjectString,
  state: State,
  depth: number,
): Resolved {
  const query = parseSubject(subject);
  const { assignable } = relationDef(ctx.model, object, relation);
  let lowlink = FINAL;
  for (const stored of ctx.store.subjectsFor(object, relation)) {
    const parsed = parseSubject(stored);
    if (!parsed.ok) continue;
    if (!referenceAllows(assignable, parsed.value)) continue; // orphaned by model evolution — ignore
    if (stored === subject) return { value: true, lowlink }; // exact direct match
    const r = match(parsed.value)
      .with({ kind: 'direct' }, () => final(false)) // already handled by the exact-match check
      .with({ kind: 'wildcard' }, (w) => final(query.ok && query.value.type === w.type))
      .with({ kind: 'userset' }, (u) =>
        resolve(ctx, `${u.type}:${u.id}`, u.relation, subject, state, depth + 1),
      )
      .exhaustive();
    lowlink = Math.min(lowlink, r.lowlink);
    if (r.value) return { value: true, lowlink };
  }
  return { value: false, lowlink };
}

function anyOf<T>(items: readonly T[], pred: (item: T) => Resolved): Resolved {
  let lowlink = FINAL;
  for (const item of items) {
    const r = pred(item);
    lowlink = Math.min(lowlink, r.lowlink);
    if (r.value) return { value: true, lowlink };
  }
  return { value: false, lowlink };
}

function allOf<T>(items: readonly T[], pred: (item: T) => Resolved): Resolved {
  let lowlink = FINAL;
  for (const item of items) {
    const r = pred(item);
    lowlink = Math.min(lowlink, r.lowlink);
    if (!r.value) return { value: false, lowlink };
  }
  return { value: true, lowlink };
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
    .with(
      { this: P._ },
      (): ExpandTree => ({
        kind: 'leaf-users',
        users: sortUnique([...ctx.store.subjectsFor(object, ownerRelation)]),
      }),
    )
    .with(
      { computedUserset: P.select() },
      (cu): ExpandTree => ({
        kind: 'leaf-computed',
        userset: `${object}#${cu.relation}`,
      }),
    )
    .with(
      { union: P.select() },
      (u): ExpandTree => ({
        kind: 'union',
        children: u.child.map((c) => expandNode(ctx, c, object, ownerRelation)),
      }),
    )
    .with(
      { intersection: P.select() },
      (i): ExpandTree => ({
        kind: 'intersection',
        children: i.child.map((c) => expandNode(ctx, c, object, ownerRelation)),
      }),
    )
    .with(
      { difference: P.select() },
      (d): ExpandTree => ({
        kind: 'exclusion',
        base: expandNode(ctx, d.base, object, ownerRelation),
        subtract: expandNode(ctx, d.subtract, object, ownerRelation),
      }),
    )
    .with(
      { tupleToUserset: P.select() },
      (t): ExpandTree => ({
        kind: 'leaf-ttu',
        tupleset: t.tupleset.relation,
        computed: t.computedUserset.relation,
      }),
    )
    .exhaustive();
}

export function listObjects(
  ctx: EvalCtx,
  request: { subject: SubjectString; type: string; relation: string },
): readonly string[] {
  const matched: string[] = [];
  for (const object of ctx.store.objectsOfType(request.type)) {
    // Fresh per-candidate state — candidates do not share memo/cycle bookkeeping.
    if (resolve(ctx, object, request.relation, request.subject, newState(), 0).value) {
      matched.push(object);
    }
  }
  return sortUnique(matched);
}

// listUsers (§14, docs/12) — the mirror of listObjects: candidate DIRECT subjects of `userType`, admitted iff
// check is true. Interprets the model independently of @zanzibar-ts/core (honest-oracle boundary).
export function listUsers(
  ctx: EvalCtx,
  request: { object: string; relation: string; userType: string },
): readonly string[] {
  const matched: string[] = [];
  for (const subject of ctx.store.subjectsOfType(request.userType)) {
    // Fresh per-candidate state — candidates do not share memo/cycle bookkeeping.
    if (resolve(ctx, request.object, request.relation, subject, newState(), 0).value) {
      matched.push(subject);
    }
  }
  return sortUnique(matched);
}
