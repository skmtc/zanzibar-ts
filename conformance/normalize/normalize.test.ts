import { assert, assertEquals } from '@std/assert';
import type { ExpandTree } from '@/ir/types.ts';
import type { EngineResult } from '@/driver/types.ts';
import { idSetsEqual, sortUnique } from '@/normalize/order.ts';
import { expandTreesEqual, flattenExpandTree } from '@/normalize/expand.ts';
import {
  compareCheck,
  compareExpand,
  compareListObjects,
  isCrossComparable,
  toCheckTriState,
} from '@/normalize/compare.ts';

const ids = (value: readonly string[]): EngineResult<readonly string[]> => ({ ok: true, value });
const tree = (value: ExpandTree): EngineResult<ExpandTree> => ({ ok: true, value });

// --- order / sets -------------------------------------------------------------------------------

Deno.test('sortUnique dedupes and orders deterministically', () => {
  assertEquals(sortUnique(['b', 'a', 'b', 'c']), ['a', 'b', 'c']);
});

Deno.test('listObjects differing only in order compare equal', () => {
  assert(
    compareListObjects(ids(['document:2', 'document:1']), ids(['document:1', 'document:2'])).equal,
  );
});

Deno.test('listObjects with different members compare unequal', () => {
  assert(!compareListObjects(ids(['document:1']), ids(['document:2'])).equal);
});

Deno.test('idSetsEqual ignores order and duplicates', () => {
  assert(idSetsEqual(['a', 'b', 'a'], ['b', 'a']));
});

// --- expand canonicalization --------------------------------------------------------------------

const leaf = (...users: string[]): ExpandTree => ({ kind: 'leaf', users });

Deno.test('union children reordered compare equal', () => {
  const a: ExpandTree = { kind: 'union', children: [leaf('user:anne'), leaf('user:bob')] };
  const b: ExpandTree = { kind: 'union', children: [leaf('user:bob'), leaf('user:anne')] };
  assert(expandTreesEqual(a, b));
});

Deno.test('union with different members compare unequal', () => {
  const a: ExpandTree = { kind: 'union', children: [leaf('user:anne'), leaf('user:bob')] };
  const b: ExpandTree = { kind: 'union', children: [leaf('user:anne'), leaf('user:carol')] };
  assert(!expandTreesEqual(a, b));
});

Deno.test('intersection children reordered compare equal', () => {
  const a: ExpandTree = { kind: 'intersection', children: [leaf('user:anne'), leaf('user:bob')] };
  const b: ExpandTree = { kind: 'intersection', children: [leaf('user:bob'), leaf('user:anne')] };
  assert(expandTreesEqual(a, b));
});

Deno.test('exclusion base/subtract swap compares UNEQUAL', () => {
  const a: ExpandTree = { kind: 'exclusion', base: leaf('user:anne'), subtract: leaf('user:bob') };
  const b: ExpandTree = { kind: 'exclusion', base: leaf('user:bob'), subtract: leaf('user:anne') };
  assert(!expandTreesEqual(a, b));
});

// --- flattened-set extractor (set algebra) ------------------------------------------------------

Deno.test('flatten resolves union ∪', () => {
  const t: ExpandTree = { kind: 'union', children: [leaf('user:a', 'user:b'), leaf('user:c')] };
  assertEquals(flattenExpandTree(t), ['user:a', 'user:b', 'user:c']);
});

Deno.test('flatten resolves intersection ∩', () => {
  const t: ExpandTree = {
    kind: 'intersection',
    children: [leaf('user:a', 'user:b'), leaf('user:b', 'user:c')],
  };
  assertEquals(flattenExpandTree(t), ['user:b']);
});

Deno.test('flatten resolves exclusion base \\ subtract through nesting', () => {
  const t: ExpandTree = {
    kind: 'exclusion',
    base: { kind: 'union', children: [leaf('user:a', 'user:b'), leaf('user:c')] },
    subtract: leaf('user:b'),
  };
  assertEquals(flattenExpandTree(t), ['user:a', 'user:c']);
});

Deno.test('flatten descends through computed/ttu wrappers', () => {
  const t: ExpandTree = { kind: 'computed', relation: 'viewer', child: leaf('user:a') };
  assertEquals(flattenExpandTree(t), ['user:a']);
});

// --- tri-state ----------------------------------------------------------------------------------

Deno.test('toCheckTriState maps ok/error', () => {
  assertEquals(toCheckTriState({ ok: true, value: true }), 'true');
  assertEquals(toCheckTriState({ ok: true, value: false }), 'false');
  assertEquals(toCheckTriState({ ok: false, error: 'cycle_detected' }), 'error');
});

Deno.test('tri-state values are pairwise distinct under the comparator', () => {
  const t: EngineResult<boolean> = { ok: true, value: true };
  const f: EngineResult<boolean> = { ok: true, value: false };
  const e: EngineResult<boolean> = { ok: false, error: 'internal' };
  assert(!compareCheck(t, f).equal); // true ≠ false
  assert(!compareCheck(t, e).equal); // true ≠ error
  assert(!compareCheck(f, e).equal); // false ≠ error
  assert(compareCheck(t, { ok: true, value: true }).equal);
});

Deno.test('two errors agree at tri-state regardless of category', () => {
  const a: EngineResult<boolean> = { ok: false, error: 'cycle_detected' };
  const b: EngineResult<boolean> = { ok: false, error: 'internal' };
  assert(compareCheck(a, b).equal);
});

// --- expand comparison modes --------------------------------------------------------------------

Deno.test('structurally different trees: unequal in structural mode, equal flattened', () => {
  const a = tree({ kind: 'union', children: [leaf('user:a'), leaf('user:b')] });
  const b = tree(leaf('user:a', 'user:b'));
  assert(!compareExpand(a, b, 'structural', 'structural').equal);
  assert(compareExpand(a, b, 'structural', 'flattened').equal);
});

Deno.test('both-error expand agrees; mixed disagrees', () => {
  const err: EngineResult<ExpandTree> = { ok: false, error: 'relation_not_found' };
  assert(compareExpand(err, err, 'structural', 'structural').equal);
  assert(!compareExpand(err, tree(leaf('user:a')), 'structural', 'structural').equal);
});

// --- fence gate ---------------------------------------------------------------------------------

Deno.test('fenced cases are excluded from cross-compare', () => {
  assert(isCrossComparable(undefined));
  assert(!isCrossComparable('cycle'));
  assert(!isCrossComparable('wildcard-exclusion'));
});
