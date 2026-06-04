// Result comparison + the cross-compare gate (docs/05-normalization.md §4–5).
// Comparison is at the tri-state level: an `error` on both sides agrees regardless of category (the
// error category is diagnostic; goldens assert tri-state — docs/03 §4). The runner composes these.

import { match } from 'ts-pattern';
import type { EngineResult, ExpandMode } from '@/driver/types.ts';
import type { ExpandTree, FenceReason, TriState } from '@/ir/types.ts';
import { idSetsEqual } from '@/normalize/order.ts';
import { expandTreesEqual } from '@/normalize/expand.ts';

export type Comparison =
  | { readonly equal: true }
  | { readonly equal: false; readonly reason: string };

const EQUAL: Comparison = { equal: true };

function unequal(reason: string): Comparison {
  return { equal: false, reason };
}

export function toCheckTriState(result: EngineResult<boolean>): TriState {
  return match(result)
    .with({ ok: true }, (r): TriState => (r.value ? 'true' : 'false'))
    .with({ ok: false }, (): TriState => 'error')
    .exhaustive();
}

export function compareCheck(a: EngineResult<boolean>, b: EngineResult<boolean>): Comparison {
  const ta = toCheckTriState(a);
  const tb = toCheckTriState(b);
  return ta === tb ? EQUAL : unequal(`check: ${ta} ≠ ${tb}`);
}

export function compareListObjects(
  a: EngineResult<readonly string[]>,
  b: EngineResult<readonly string[]>,
): Comparison {
  return match<[EngineResult<readonly string[]>, EngineResult<readonly string[]>]>([a, b])
    .with([{ ok: false }, { ok: false }], () => EQUAL)
    .with(
      [{ ok: true }, { ok: true }],
      ([x, y]) => idSetsEqual(x.value, y.value) ? EQUAL : unequal('listObjects: sets differ'),
    )
    .otherwise(() => unequal('listObjects: one errored, one resolved'));
}

export function compareExpand(
  a: EngineResult<ExpandTree>,
  b: EngineResult<ExpandTree>,
  modeA: ExpandMode,
  modeB: ExpandMode,
): Comparison {
  return match<[EngineResult<ExpandTree>, EngineResult<ExpandTree>]>([a, b])
    .with([{ ok: false }, { ok: false }], () => EQUAL)
    .with([{ ok: true }, { ok: true }], ([x, y]) => {
      if (modeA === 'structural' && modeB === 'structural') {
        return expandTreesEqual(x.value, y.value) ? EQUAL : unequal('expand: trees differ');
      }
      // Expand-tree shape is a documented by-design divergence (matrix §5): a `flattened`-mode driver
      // (SpiceDB) is NOT structurally cross-compared on expand — the differential runner skips it and
      // corroborates SpiceDB on check + listObjects instead. Unreachable from the runner; kept as an
      // explicit "not comparable" signal for direct callers.
      return unequal('expand: flattened-mode trees are not structurally comparable (matrix §5)');
    })
    .otherwise(() => unequal('expand: one errored, one resolved'));
}

/** A fenced case is excluded from cross-engine comparison (matrix §4/§5). */
export function isCrossComparable(fenced?: FenceReason): boolean {
  return fenced === undefined;
}
