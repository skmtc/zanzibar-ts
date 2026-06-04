// Expand-tree canonicalization + flattened-set extraction (docs/05-normalization.md §3).
//
// Canonicalization makes set nodes (union/intersection) order-independent so two engines that emit
// children in different orders compare equal; exclusion stays order-DEPENDENT (base ≠ subtract).
// Flattening evaluates the set algebra to the resolved subject set — the comparable form for
// `flattened`-mode engines (SpiceDB, matrix §5) and a cross-check against `check` (CHECKLIST 3.6b).

import { match } from 'ts-pattern';
import type { ExpandTree, SubjectString } from '@/ir/types.ts';
import { compareStrings, sortUnique } from '@/normalize/order.ts';

export function canonicalizeExpandTree(tree: ExpandTree): ExpandTree {
  return match(tree)
    .with({ kind: 'leaf' }, (t): ExpandTree => ({ kind: 'leaf', users: sortUnique(t.users) }))
    .with(
      { kind: 'union' },
      (t): ExpandTree => ({ kind: 'union', children: sortChildren(t.children) }),
    )
    .with(
      { kind: 'intersection' },
      (t): ExpandTree => ({ kind: 'intersection', children: sortChildren(t.children) }),
    )
    .with({ kind: 'exclusion' }, (t): ExpandTree => ({
      kind: 'exclusion',
      base: canonicalizeExpandTree(t.base),
      subtract: canonicalizeExpandTree(t.subtract),
    }))
    .with({ kind: 'computed' }, (t): ExpandTree => ({
      kind: 'computed',
      relation: t.relation,
      child: canonicalizeExpandTree(t.child),
    }))
    .with({ kind: 'ttu' }, (t): ExpandTree => ({
      kind: 'ttu',
      tupleset: t.tupleset,
      computedRelation: t.computedRelation,
      child: canonicalizeExpandTree(t.child),
    }))
    .exhaustive();
}

/** Canonicalize each child, then order set-node children by a stable structural key. */
function sortChildren(children: readonly ExpandTree[]): readonly ExpandTree[] {
  return children
    .map(canonicalizeExpandTree)
    .sort((a, b) => compareStrings(JSON.stringify(a), JSON.stringify(b)));
}

export function expandTreesEqual(a: ExpandTree, b: ExpandTree): boolean {
  return JSON.stringify(canonicalizeExpandTree(a)) === JSON.stringify(canonicalizeExpandTree(b));
}

/** Evaluate the tree's set algebra to the resolved, sorted subject set. */
export function flattenExpandTree(tree: ExpandTree): readonly SubjectString[] {
  return sortUnique([...resolveSet(tree)]);
}

function resolveSet(tree: ExpandTree): ReadonlySet<string> {
  return match(tree)
    .with({ kind: 'leaf' }, (t) => new Set<string>(t.users))
    .with(
      { kind: 'union' },
      (t) =>
        t.children.reduce<Set<string>>((acc, c) => union(acc, resolveSet(c)), new Set<string>()),
    )
    .with({ kind: 'intersection' }, (t): ReadonlySet<string> => {
      if (t.children.length === 0) return new Set<string>();
      return t.children.map(resolveSet).reduce((acc, s) => intersect(acc, s));
    })
    .with({ kind: 'exclusion' }, (t) => difference(resolveSet(t.base), resolveSet(t.subtract)))
    .with({ kind: 'computed' }, (t) => resolveSet(t.child))
    .with({ kind: 'ttu' }, (t) => resolveSet(t.child))
    .exhaustive();
}

function union(a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> {
  const r = new Set<string>(a);
  for (const x of b) r.add(x);
  return r;
}

function intersect(a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> {
  const r = new Set<string>();
  for (const x of a) if (b.has(x)) r.add(x);
  return r;
}

function difference(a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> {
  const r = new Set<string>();
  for (const x of a) if (!b.has(x)) r.add(x);
  return r;
}
