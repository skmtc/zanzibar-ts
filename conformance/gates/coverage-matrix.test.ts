import { assert, assertEquals } from '@std/assert';
import type { ConstructTag } from '@/ir/types.ts';
import { cellIds, COVERAGE_CELLS } from '@/gates/coverage-matrix.ts';

const C1_C8: ReadonlySet<ConstructTag> = new Set(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);

Deno.test('matrix is non-empty', () => {
  assert(COVERAGE_CELLS.length > 0);
});

Deno.test('cell ids are unique', () => {
  const ids = cellIds();
  assertEquals(new Set(ids).size, ids.length);
});

Deno.test('every cell tags ≥1 in-scope (C1–C8) construct', () => {
  for (const cell of COVERAGE_CELLS) {
    assert(cell.tags.length > 0, `${cell.id} has no tags`);
    assert(cell.tags.every((t) => C1_C8.has(t)), `${cell.id} tags an out-of-scope construct`);
  }
});

Deno.test('all eight C1–C8 constructs are represented by at least one cell', () => {
  const covered = new Set(COVERAGE_CELLS.flatMap((c) => c.tags));
  for (const tag of C1_C8) assert(covered.has(tag), `no cell exercises ${tag}`);
});
