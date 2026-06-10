// Datalog / relational oracle (CHECKLIST §8.4). A THIRD, paradigm-independent interpreter of OpenFGA
// semantics: where the brute-force reference and the engine both resolve a query TOP-DOWN (recursive
// descent with a per-query memo), this computes the ENTIRE membership relation BOTTOM-UP to a fixpoint —
// exactly how a Datalog evaluator materializes an IDB. A bug that lives in a *shared misunderstanding*
// of the semantics (one both top-down resolvers inherit) shows up as a divergence here, because the
// control flow is fundamentally different.
//
// The encoding is textbook stratified Datalog over a single derived predicate
//   member(Object, Relation, Subject)  — "Subject holds Relation on Object"
// with the EDB being the stored tuples. Each rewrite construct becomes rules:
//   this            member(O,rel,S) :- tuple(O,rel,S)                              [+ userset / wildcard expansion]
//   computedUserset member(O,rel,S) :- member(O,r2,S)
//   tupleToUserset  member(O,rel,S) :- tuple(O,ts,P), member(P,r2,S)              (the arrow, C9–C11)
//   union           one rule per child (disjunction)
//   intersection    one rule, all children in the body (conjunction)
//   difference      member(O,rel,S) :- base(O,S), NOT subtract(O,S)               (stratified negation)
// Negation (difference) is stratified: the subtracted sub-expression is forced into a STRICTLY lower
// stratum, so it is fully materialized before the difference is taken — the standard soundness
// condition. OpenFGA rejects negation cycles, so a valid model always stratifies; an unstratifiable
// model throws (surfaced as an oracle error, never a silent wrong answer).
//
// Honest-oracle boundary: lives in conformance, imports nothing from `@zanzibar-ts/core`. Trustworthy by
// inspection — naive per-stratum fixpoint, sets only, no clever indexing.

import { match, P } from 'ts-pattern';
import type {
  OpenFgaJsonModel,
  OpenFgaRelationReference,
  OpenFgaUserset,
} from '#ir/openfga-model.ts';
import type { ErrorCategory } from '#normalize/errors.ts';
import type { Subject, Tuple } from '#ir/types.ts';
import { parseObject, parseSubject } from '#ir/subject.ts';
import { sortUnique } from '#normalize/order.ts';

/** Thrown for evaluation errors; the driver maps `category` into the tri-state `error`. */
export class DatalogEvalError extends Error {
  readonly category: ErrorCategory;
  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.name = 'DatalogEvalError';
    this.category = category;
  }
}

const relKey = (type: string, relation: string): string => `${type}#${relation}`;
const memberKey = (object: string, relation: string): string => `${object}#${relation}`;

/** Does a stored subject still satisfy the relation's CURRENT type restrictions (matrix §8.8)? Tuples
 * orphaned by model evolution (a narrowed `directly_related_user_types`) are ignored, matching OpenFGA.
 * Implemented independently of the reference (honest-oracle boundary). */
function refAllows(refs: readonly OpenFgaRelationReference[], stored: Subject): boolean {
  return refs.some((r) =>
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

interface CompiledModel {
  /** type → relation → rewrite. */
  readonly relations: ReadonlyMap<string, ReadonlyMap<string, OpenFgaUserset>>;
  /** `type#relation` → the relation's declared assignable references (metadata). */
  readonly refs: ReadonlyMap<string, readonly OpenFgaRelationReference[]>;
  /** Ordered strata of `type#relation` keys (ascending; lower strata materialize first). */
  readonly strata: readonly (readonly string[])[];
}

function compileModel(model: OpenFgaJsonModel): CompiledModel {
  const relations = new Map<string, Map<string, OpenFgaUserset>>();
  const refs = new Map<string, readonly OpenFgaRelationReference[]>();
  for (const def of model.type_definitions) {
    const rels = new Map<string, OpenFgaUserset>();
    for (const [name, rewrite] of Object.entries(def.relations ?? {})) {
      rels.set(name, rewrite);
      refs.set(
        relKey(def.type, name),
        def.metadata?.relations?.[name]?.directly_related_user_types ?? [],
      );
    }
    relations.set(def.type, rels);
  }
  return { relations, refs, strata: stratify(relations, refs) };
}

// --- stratification -----------------------------------------------------------------------------

interface DepEdge {
  readonly from: string; // `type#relation`
  readonly to: string;
  readonly negative: boolean;
}

/** Collect the dependency edges of one rewrite (polarity flips under a difference's subtract). */
function collectDeps(
  node: OpenFgaUserset,
  type: string,
  ownerRel: string,
  refs: CompiledModel['refs'],
  negative: boolean,
  out: DepEdge[],
): void {
  const from = relKey(type, ownerRel);
  match(node)
    .with({ this: P._ }, () => {
      // userset references (e.g. `group#member`) become positive deps on (refType, refRelation).
      for (const ref of refs.get(from) ?? []) {
        if (ref.relation !== undefined) {
          out.push({ from, to: relKey(ref.type, ref.relation), negative });
        }
      }
    })
    .with({ computedUserset: P._ }, (n) => {
      out.push({ from, to: relKey(type, n.computedUserset.relation), negative });
    })
    .with({ tupleToUserset: P._ }, (n) => {
      // arrow: depends on `computedUserset` on every type the tupleset relation may point at.
      for (const ref of refs.get(relKey(type, n.tupleToUserset.tupleset.relation)) ?? []) {
        out.push({
          from,
          to: relKey(ref.type, n.tupleToUserset.computedUserset.relation),
          negative,
        });
      }
    })
    .with({ union: P._ }, (n) => {
      for (const c of n.union.child) collectDeps(c, type, ownerRel, refs, negative, out);
    })
    .with({ intersection: P._ }, (n) => {
      for (const c of n.intersection.child) collectDeps(c, type, ownerRel, refs, negative, out);
    })
    .with({ difference: P._ }, (n) => {
      collectDeps(n.difference.base, type, ownerRel, refs, negative, out);
      collectDeps(n.difference.subtract, type, ownerRel, refs, !negative, out); // negate
    })
    .otherwise(() => {
      throw new DatalogEvalError('unsupported', `unknown rewrite node: ${JSON.stringify(node)}`);
    });
}

/** Assign each `type#relation` a stratum: stratum(p) ≥ stratum(q) for p→q, strictly > if negated. */
function stratify(
  relations: ReadonlyMap<string, ReadonlyMap<string, OpenFgaUserset>>,
  refs: CompiledModel['refs'],
): readonly (readonly string[])[] {
  const nodes: string[] = [];
  const edges: DepEdge[] = [];
  for (const [type, rels] of relations) {
    for (const [name, rewrite] of rels) {
      nodes.push(relKey(type, name));
      collectDeps(rewrite, type, name, refs, false, edges);
    }
  }
  const stratum = new Map<string, number>(nodes.map((n) => [n, 0]));
  // Iterate the constraint stratum(from) ≥ stratum(to)(+1 if negative) to a fixpoint. A node forced
  // above |nodes| means a negation cycle (no valid stratification) — OpenFGA forbids these.
  for (let round = 0; round <= nodes.length; round++) {
    let changed = false;
    for (const { from, to, negative } of edges) {
      const want = (stratum.get(to) ?? 0) + (negative ? 1 : 0);
      if ((stratum.get(from) ?? 0) < want) {
        stratum.set(from, want);
        changed = true;
      }
    }
    if (!changed) break;
    if (round === nodes.length) {
      throw new DatalogEvalError('cycle_detected', 'model is not stratifiable (negation cycle)');
    }
  }
  const byLevel = new Map<number, string[]>();
  for (const [node, level] of stratum) {
    const bucket = byLevel.get(level) ?? [];
    bucket.push(node);
    byLevel.set(level, bucket);
  }
  return [...byLevel.keys()].sort((a, b) => a - b).map((level) => byLevel.get(level) ?? []);
}

// --- the materialized program -------------------------------------------------------------------

const objectType = (object: string): string => {
  const parsed = parseObject(object);
  if (!parsed.ok) throw new DatalogEvalError('validation', parsed.error);
  return parsed.value.type;
};

export class DatalogProgram {
  #compiled: CompiledModel = { relations: new Map(), refs: new Map(), strata: [] };
  /** `object#relation` → subjects/objects in the user position (raw EDB tuples). */
  readonly #edb = new Map<string, Set<string>>();
  /** objects of a type that appear in any tuple (the listObjects candidate set). */
  readonly #objectsByType = new Map<string, Set<string>>();
  /** every concrete subject seen (for wildcard expansion). */
  readonly #subjectsByType = new Map<string, Set<string>>();
  /** memoized materialized membership: `object#relation` → resolved subject set. */
  #idb: Map<string, Set<string>> | undefined;

  loadModel(model: OpenFgaJsonModel): void {
    this.#compiled = compileModel(model);
    this.reset();
  }

  /** Replace the model mid-case, KEEPING the EDB tuples — model evolution (matrix §8.8). Only the
   * materialization is invalidated; tuples orphaned by narrowed restrictions are dropped at `#evalThis`. */
  swapModel(model: OpenFgaJsonModel): void {
    this.#compiled = compileModel(model);
    this.#idb = undefined;
  }

  reset(): void {
    this.#edb.clear();
    this.#objectsByType.clear();
    this.#subjectsByType.clear();
    this.#idb = undefined;
  }

  writeTuples(tuples: readonly Tuple[]): void {
    for (const t of tuples) {
      const key = memberKey(t.object, t.relation);
      const bucket = this.#edb.get(key) ?? new Set<string>();
      bucket.add(t.user);
      this.#edb.set(key, bucket);

      const type = objectType(t.object);
      const objs = this.#objectsByType.get(type) ?? new Set<string>();
      objs.add(t.object);
      this.#objectsByType.set(type, objs);

      const subj = parseSubject(t.user);
      if (subj.ok && subj.value.kind === 'direct') {
        const set = this.#subjectsByType.get(subj.value.type) ?? new Set<string>();
        set.add(t.user);
        this.#subjectsByType.set(subj.value.type, set);
      }
    }
    this.#idb = undefined; // invalidate the materialization
  }

  // --- public query surface ---------------------------------------------------------------------

  check(object: string, relation: string, subject: string): boolean {
    this.#assertDefined(object, relation);
    return this.#holds(this.#materialize().get(memberKey(object, relation)), subject);
  }

  listObjects(type: string, relation: string, subject: string): readonly string[] {
    const rels = this.#compiled.relations.get(type);
    if (rels === undefined) throw new DatalogEvalError('type_not_found', `type "${type}"`);
    if (!rels.has(relation)) {
      throw new DatalogEvalError('relation_not_found', `relation "${relation}" on "${type}"`);
    }
    const idb = this.#materialize();
    const matched: string[] = [];
    for (const object of this.#objectsByType.get(type) ?? []) {
      if (this.#holds(idb.get(memberKey(object, relation)), subject)) matched.push(object);
    }
    return sortUnique(matched);
  }

  /** Resolved set of `user:`-typed subjects holding `relation` on `object` (flattened expand). */
  expandUsers(object: string, relation: string): readonly string[] {
    this.#assertDefined(object, relation);
    const members = this.#materialize().get(memberKey(object, relation)) ?? new Set<string>();
    return sortUnique(
      [...members].filter((s) => s.startsWith('user:') && !s.includes('#') && !s.endsWith(':*')),
    );
  }

  #assertDefined(object: string, relation: string): void {
    const type = objectType(object);
    const rels = this.#compiled.relations.get(type);
    if (rels === undefined) throw new DatalogEvalError('type_not_found', `type "${type}"`);
    if (!rels.has(relation)) {
      throw new DatalogEvalError('relation_not_found', `relation "${relation}" on "${type}"`);
    }
  }

  // --- bottom-up materialization (the Datalog fixpoint) -----------------------------------------

  #materialize(): ReadonlyMap<string, Set<string>> {
    if (this.#idb !== undefined) return this.#idb;
    const idb = new Map<string, Set<string>>();
    const get = (object: string, relation: string): ReadonlySet<string> =>
      idb.get(memberKey(object, relation)) ?? EMPTY;

    for (const stratum of this.#compiled.strata) {
      // naive fixpoint within the stratum: grow membership until nothing new (monotone — negated deps
      // live in strictly lower, already-final strata).
      for (;;) {
        let changed = false;
        for (const key of stratum) {
          const hash = key.indexOf('#');
          const type = key.slice(0, hash);
          const relation = key.slice(hash + 1);
          const rewrite = this.#compiled.relations.get(type)?.get(relation);
          if (rewrite === undefined) continue;
          for (const object of this.#objectsByType.get(type) ?? []) {
            const derived = this.#evalExpr(rewrite, object, relation, get);
            const mk = memberKey(object, relation);
            let bucket = idb.get(mk);
            if (bucket === undefined) {
              bucket = new Set<string>();
              idb.set(mk, bucket);
            }
            for (const s of derived) {
              if (!bucket.has(s)) {
                bucket.add(s);
                changed = true;
              }
            }
          }
        }
        if (!changed) break;
      }
    }
    this.#idb = idb;
    return idb;
  }

  #evalExpr(
    node: OpenFgaUserset,
    object: string,
    ownerRel: string,
    get: (object: string, relation: string) => ReadonlySet<string>,
  ): Set<string> {
    return match(node)
      .with({ this: P._ }, () => this.#evalThis(object, ownerRel, get))
      .with({ computedUserset: P._ }, (n) => new Set(get(object, n.computedUserset.relation)))
      .with({ tupleToUserset: P._ }, (n) => {
        const out = new Set<string>();
        const tupleset = n.tupleToUserset.tupleset.relation;
        // The tupleset relation's CURRENT type restrictions (matrix §8.8): a parent pointing to a type
        // the tupleset no longer allows (narrowed by model evolution) is orphaned and ignored, mirroring
        // `#evalThis`. The tupleset read was previously raw — an over-grant (§9.18, corpus-found).
        const tuplesetRefs = this.#compiled.refs.get(relKey(objectType(object), tupleset)) ?? [];
        for (const parent of this.#edb.get(memberKey(object, tupleset)) ?? []) {
          const p = parseSubject(parent);
          if (!p.ok || !refAllows(tuplesetRefs, p.value)) continue; // orphaned parent — ignore
          for (const s of get(parent, n.tupleToUserset.computedUserset.relation)) out.add(s);
        }
        return out;
      })
      .with({ union: P._ }, (n) => {
        const out = new Set<string>();
        for (const c of n.union.child) {
          for (const s of this.#evalExpr(c, object, ownerRel, get)) out.add(s);
        }
        return out;
      })
      .with({ intersection: P._ }, (n) => {
        const sets = n.intersection.child.map((c) => this.#evalExpr(c, object, ownerRel, get));
        return intersectAll(sets);
      })
      .with({ difference: P._ }, (n) => {
        const base = this.#evalExpr(n.difference.base, object, ownerRel, get);
        const subtract = this.#evalExpr(n.difference.subtract, object, ownerRel, get);
        for (const s of subtract) base.delete(s);
        return base;
      })
      .otherwise(() => {
        throw new DatalogEvalError('unsupported', `unknown rewrite node: ${JSON.stringify(node)}`);
      });
  }

  /**
   * `this`: every stored subject grants ITSELF (the exact-match rule — this is how a userset-as-user
   * query like `document:1#viewer@group:x#member`, or a literal `user:*`, matches), and in addition a
   * userset subject contributes its resolved members and a wildcard contributes the concrete subjects
   * of its type. The literal `type:*` is kept in the set as a wildcard MARKER that {@link #holds}
   * resolves against any concrete subject of that type at query time (mirroring the reference, which
   * never enumerates the open subject universe).
   */
  #evalThis(
    object: string,
    ownerRel: string,
    get: (object: string, relation: string) => ReadonlySet<string>,
  ): Set<string> {
    const out = new Set<string>();
    const refs = this.#compiled.refs.get(relKey(objectType(object), ownerRel)) ?? [];
    for (const raw of this.#edb.get(memberKey(object, ownerRel)) ?? []) {
      const subj = parseSubject(raw);
      if (!subj.ok) continue;
      if (!refAllows(refs, subj.value)) continue; // orphaned by model evolution — ignore
      out.add(raw); // exact-match: the stored subject grants itself (direct, userset, or wildcard marker)
      match(subj.value)
        .with({ kind: 'direct' }, () => {}) // already added above
        .with({ kind: 'userset' }, (s) => {
          for (const m of get(`${s.type}:${s.id}`, s.relation)) out.add(m);
        })
        .with({ kind: 'wildcard' }, (s) => {
          for (const m of this.#subjectsByType.get(s.type) ?? []) out.add(m);
        })
        .exhaustive();
    }
    return out;
  }

  /** Membership test against a resolved set: exact match, or a `type:*` wildcard marker for the type. */
  #holds(members: ReadonlySet<string> | undefined, subject: string): boolean {
    if (members === undefined) return false;
    if (members.has(subject)) return true;
    const subj = parseSubject(subject);
    return subj.ok && subj.value.kind === 'direct' && members.has(`${subj.value.type}:*`);
  }
}

const EMPTY: ReadonlySet<string> = new Set();

function intersectAll(sets: readonly Set<string>[]): Set<string> {
  if (sets.length === 0) return new Set();
  const [first, ...rest] = sets;
  const out = new Set<string>();
  for (const x of first) if (rest.every((s) => s.has(x))) out.add(x);
  return out;
}
