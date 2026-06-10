import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { ConstructTag } from '#ir/types.ts';
import { cellIds, COVERAGE_CELLS } from '#gates/coverage-matrix.ts';

// In-scope after Phase 4: C1–C8 (common core) + C9–C11 (TTU arrow + nesting).
const IN_SCOPE: ReadonlySet<ConstructTag> = new Set([
  'C1',
  'C2',
  'C3',
  'C4',
  'C5',
  'C6',
  'C7',
  'C8',
  'C9',
  'C10',
  'C11',
]);

test('matrix is non-empty', () => {
  assert(COVERAGE_CELLS.length > 0);
});

test('cell ids are unique', () => {
  const ids = cellIds();
  assertEquals(new Set(ids).size, ids.length);
});

test('every cell tags ≥1 in-scope (C1–C11) construct', () => {
  for (const cell of COVERAGE_CELLS) {
    assert(cell.tags.length > 0, `${cell.id} has no tags`);
    assert(
      cell.tags.every((t) => IN_SCOPE.has(t)),
      `${cell.id} tags an out-of-scope construct`,
    );
  }
});

test('all eleven C1–C11 constructs are represented by at least one cell', () => {
  const covered = new Set(COVERAGE_CELLS.flatMap((c) => c.tags));
  for (const tag of IN_SCOPE) assert(covered.has(tag), `no cell exercises ${tag}`);
});
