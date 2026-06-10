// §9.9 — property-test the HARNESS judges (docs/08 §4.7). The differential is only as trustworthy as the
// functions that decide "equal": `sortUnique` / `idSetsEqual` (the set normaliser) and `compareCheck` /
// `compareListObjects` / `compareExpand` (the result comparators). A comparator that is NOT a genuine
// equivalence relation — e.g. a future "close enough" compare that loses transitivity — would silently let
// real divergences pass agreement. These pin the algebraic laws with fast-check. Offline.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type { EngineResult, ExpandMode } from '#driver/types.ts';
import type { ErrorCategory } from '#normalize/errors.ts';
import type { ExpandTree } from '#ir/types.ts';
import { idSetsEqual, sortUnique } from '#normalize/order.ts';
import { compareCheck, compareExpand, compareListObjects } from '#normalize/compare.ts';

const ALPHA = ['a', 'b', 'c', 'document:1', 'user:x', 'user:y'] as const;
const arbStrings = fc.array(fc.constantFrom(...ALPHA), { maxLength: 10 });

// --- sortUnique -----------------------------------------------------------------------------------

test('§9.9 sortUnique: idempotent, permutation-invariant, sorted, deduped', () => {
  fc.assert(
    fc.property(arbStrings, (xs) => {
      const s = sortUnique(xs);
      assertEquals([...sortUnique(s)], [...s], 'not idempotent');
      assert(new Set(s).size === s.length, 'not deduped');
      for (let i = 1; i < s.length; i++) assert(s[i - 1]! < s[i]!, 'not strictly sorted');
      assert(s.length <= new Set(xs).size + 0, 'length exceeds the distinct count');
    }),
  );
  // permutation invariance: shuffling the input cannot change the normalised output.
  fc.assert(
    fc.property(arbStrings, fc.array(fc.nat(), { maxLength: 10 }), (xs, perm) => {
      const shuffled = [...xs].sort(
        (a, b) => (perm[xs.indexOf(a)] ?? 0) - (perm[xs.indexOf(b)] ?? 0),
      );
      assertEquals(
        [...sortUnique(shuffled)],
        [...sortUnique(xs)],
        'permutation changed the result',
      );
    }),
  );
});

// --- idSetsEqual is an equivalence relation -------------------------------------------------------

test('§9.9 idSetsEqual: reflexive, symmetric, transitive, order/dup-independent', () => {
  fc.assert(
    fc.property(arbStrings, arbStrings, arbStrings, (a, b, c) => {
      assert(idSetsEqual(a, a), 'not reflexive');
      assertEquals(idSetsEqual(a, b), idSetsEqual(b, a), 'not symmetric');
      if (idSetsEqual(a, b) && idSetsEqual(b, c)) assert(idSetsEqual(a, c), 'not transitive');
      // order- and duplicate-independent: a set equals its shuffled, duplicated self.
      assert(idSetsEqual(a, [...a].reverse().concat(a)), 'not order/dup-independent');
    }),
  );
});

// --- compareCheck / compareListObjects are equivalence relations ----------------------------------

const arbCheck: fc.Arbitrary<EngineResult<boolean>> = fc.oneof(
  fc.boolean().map((v): EngineResult<boolean> => ({ ok: true, value: v })),
  fc
    .constantFrom<ErrorCategory>('validation', 'internal', 'type_not_found')
    .map((e): EngineResult<boolean> => ({ ok: false, error: e })),
);

const arbList: fc.Arbitrary<EngineResult<readonly string[]>> = fc.oneof(
  arbStrings.map((xs): EngineResult<readonly string[]> => ({ ok: true, value: xs })),
  fc
    .constantFrom<ErrorCategory>('validation', 'internal')
    .map((e): EngineResult<readonly string[]> => ({ ok: false, error: e })),
);

function assertEquivalence<T>(
  arb: fc.Arbitrary<T>,
  eq: (a: T, b: T) => boolean,
  label: string,
): void {
  fc.assert(
    fc.property(arb, arb, arb, (a, b, c) => {
      assert(eq(a, a), `${label}: not reflexive`);
      assertEquals(eq(a, b), eq(b, a), `${label}: not symmetric`);
      if (eq(a, b) && eq(b, c)) assert(eq(a, c), `${label}: not transitive`);
    }),
    { numRuns: 500 },
  );
}

test('§9.9 compareCheck is an equivalence relation', () => {
  assertEquivalence(arbCheck, (a, b) => compareCheck(a, b).equal, 'compareCheck');
});

test('§9.9 compareListObjects is an equivalence relation', () => {
  assertEquivalence(arbList, (a, b) => compareListObjects(a, b).equal, 'compareListObjects');
});

// --- compareExpand (structural) reflexive + symmetric ---------------------------------------------

const leaf = (users: string[]): ExpandTree => ({ kind: 'leaf-users', users });
const arbExpand: fc.Arbitrary<EngineResult<ExpandTree>> = fc.oneof(
  arbStrings.map((xs): EngineResult<ExpandTree> => ({ ok: true, value: leaf([...xs]) })),
  fc.record({ relation: fc.constantFrom('viewer', 'editor') }).map(
    ({ relation }): EngineResult<ExpandTree> => ({
      ok: true,
      value: { kind: 'leaf-computed', userset: `document:1#${relation}` },
    }),
  ),
  fc.constant<EngineResult<ExpandTree>>({ ok: false, error: 'internal' }),
);
const S: ExpandMode = 'structural';

test('§9.9 compareExpand (structural) is reflexive + symmetric', () => {
  fc.assert(
    fc.property(arbExpand, arbExpand, (a, b) => {
      assert(compareExpand(a, a, S, S).equal, 'not reflexive');
      assertEquals(
        compareExpand(a, b, S, S).equal,
        compareExpand(b, a, S, S).equal,
        'not symmetric',
      );
    }),
    { numRuns: 500 },
  );
});
