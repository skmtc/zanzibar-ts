import { assert } from '@std/assert';
import type { Tuple } from '@/ir/types.ts';
import { hasDataCycle, hasObjectDataCycle } from '@/ir/data-cycle.ts';

Deno.test('mutual userset membership (g0 ↔ g1) is a data cycle', () => {
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' },
  ];
  assert(hasDataCycle(tuples));
});

Deno.test('a userset self-loop (g0#member @ g0#member) is a data cycle', () => {
  assert(hasDataCycle([{ object: 'group:g0', relation: 'member', user: 'group:g0#member' }]));
});

Deno.test('a longer cycle (g0 → g1 → g2 → g0) is detected', () => {
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g2#member' },
    { object: 'group:g2', relation: 'member', user: 'group:g0#member' },
  ];
  assert(hasDataCycle(tuples));
});

Deno.test('no false positive: acyclic nested membership (g0 ⊇ g1, both with users) is NOT a cycle', () => {
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'user:u0' },
    { object: 'group:g0', relation: 'member', user: 'user:u1' },
    { object: 'folder:f0', relation: 'viewer', user: 'group:g0#member' },
    { object: 'document:d0', relation: 'parent', user: 'folder:f0' },
  ];
  assert(!hasDataCycle(tuples));
});

Deno.test('no false positive: direct/wildcard subjects never form a cycle', () => {
  const tuples: Tuple[] = [
    { object: 'document:1', relation: 'viewer', user: 'user:anne' },
    { object: 'document:1', relation: 'viewer', user: 'user:*' },
  ];
  assert(!hasDataCycle(tuples));
});

Deno.test('no false positive: same relation across different objects without a loop', () => {
  // g0#member → g1#member and g2#member → g1#member share a target but do not cycle back.
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g2', relation: 'member', user: 'group:g1#member' },
  ];
  assert(!hasDataCycle(tuples));
});

// --- hasObjectDataCycle (§9.18: cyclic tupleset/parent DATA, for the SpiceDB arrow-dispatch fence) -----

Deno.test('cross-type parent loop (module→document→folder→module) is an object-data cycle', () => {
  const tuples: Tuple[] = [
    { object: 'module:m', relation: 'parent', user: 'document:d' },
    { object: 'document:d', relation: 'parent', user: 'folder:f' },
    { object: 'folder:f', relation: 'parent', user: 'module:m' },
  ];
  assert(hasObjectDataCycle(tuples));
});

Deno.test('a parent self-loop (document:d#parent@document:d) is an object-data cycle', () => {
  assert(hasObjectDataCycle([{ object: 'document:d', relation: 'parent', user: 'document:d' }]));
});

Deno.test('no false positive: an acyclic parent tree + leaf user tuples is NOT an object cycle', () => {
  const tuples: Tuple[] = [
    { object: 'document:d', relation: 'parent', user: 'folder:f' }, // a tree edge
    { object: 'folder:f', relation: 'parent', user: 'folder:root' }, // deeper, still a tree
    { object: 'folder:root', relation: 'viewer', user: 'user:anne' }, // a leaf user (sink)
    { object: 'document:d', relation: 'viewer', user: 'user:bob' },
  ];
  assert(!hasObjectDataCycle(tuples));
});

Deno.test('hasObjectDataCycle ignores userset subjects (those are hasDataCycle’s domain)', () => {
  // A userset membership cycle is NOT an object cycle (its subjects are usersets, not bare objects).
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' },
  ];
  assert(!hasObjectDataCycle(tuples));
  assert(hasDataCycle(tuples)); // but the userset detector DOES catch it
});
