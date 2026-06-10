// Expand-tree canonicalization (docs/05-normalization.md §3). Trees are SHALLOW (OpenFGA-shaped):
// computed/TTU are pointer leaves. Canonicalization makes set nodes (union/intersection)
// order-independent so engines emitting children in different orders compare equal; exclusion stays
// order-DEPENDENT (base ≠ subtract).
//
// There is no pure tree→resolved-set "flatten": a `leaf-computed` is a pointer that can't be resolved
// without the model + store. Resolved-set comparison (e.g. for SpiceDB) is a Phase 5 concern.

import { match } from 'ts-pattern';
import type { ExpandTree } from '#ir/types.ts';
import { compareStrings, sortUnique } from '#normalize/order.ts';

export function canonicalizeExpandTree(tree: ExpandTree): ExpandTree {
  return match(tree)
    .with(
      { kind: 'leaf-users' },
      (t): ExpandTree => ({ kind: 'leaf-users', users: sortUnique(t.users) }),
    )
    .with(
      { kind: 'leaf-computed' },
      (t): ExpandTree => ({ kind: 'leaf-computed', userset: t.userset }),
    )
    .with(
      { kind: 'leaf-ttu' },
      (t): ExpandTree => ({
        kind: 'leaf-ttu',
        tupleset: t.tupleset,
        computed: t.computed,
      }),
    )
    .with(
      { kind: 'union' },
      (t): ExpandTree => ({ kind: 'union', children: sortChildren(t.children) }),
    )
    .with(
      { kind: 'intersection' },
      (t): ExpandTree => ({ kind: 'intersection', children: sortChildren(t.children) }),
    )
    .with(
      { kind: 'exclusion' },
      (t): ExpandTree => ({
        kind: 'exclusion',
        base: canonicalizeExpandTree(t.base),
        subtract: canonicalizeExpandTree(t.subtract),
      }),
    )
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
