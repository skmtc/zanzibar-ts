import { assert } from '@std/assert';
import type { Tuple } from '@/ir/types.ts';
import { hasDataCycle } from '@/ir/data-cycle.ts';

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
