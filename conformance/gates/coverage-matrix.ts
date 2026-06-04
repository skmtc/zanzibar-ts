// G1 construct-combination coverage matrix (CHECKLIST § Correctness gates / §0 exit gate).
// The set of in-scope cells the whole corpus (imported + curated + generated + edge) must hit. The
// generator loops until every cell is covered; an unhit cell means the corpus is blind there.
//
// This is the C1–C8 first-pass matrix. It EXTENDS in Phase 4 (TTU nestings: C9–C11, e.g. ttu-over-union)
// and may grow as real divergences surface. The hit-tracker that marks cells covered lands in Phase 2.3.

import type { ConstructTag } from '@/ir/types.ts';

export interface CoverageCell {
  readonly id: string;
  readonly description: string;
  /** Which common-core constructs this cell exercises. */
  readonly tags: readonly ConstructTag[];
}

export const COVERAGE_CELLS: readonly CoverageCell[] = [
  { id: 'C1:type-def', description: 'a bare type definition', tags: ['C1'] },
  { id: 'C2:direct-single', description: 'direct relation, single assignable type', tags: ['C2'] },
  {
    id: 'C3:direct-multi-type',
    description: 'direct relation, multiple assignable types',
    tags: ['C3'],
  },
  {
    id: 'C4:userset-subject',
    description: 'userset (subject-relation) assignable type',
    tags: ['C4'],
  },
  { id: 'C5:computed-alias', description: 'purely-computed relation (alias)', tags: ['C5'] },
  {
    id: 'C6:union-this-computed',
    description: 'union of direct + computed (blended)',
    tags: ['C6'],
  },
  { id: 'C6:union-multi-child', description: 'union with 3+ children', tags: ['C6'] },
  {
    id: 'C6:union-computed-only',
    description: 'union with no direct base (all computed)',
    tags: ['C6'],
  },
  { id: 'C7:intersection-pair', description: 'intersection of two relations', tags: ['C7'] },
  { id: 'C7:intersection-multi', description: 'intersection with 3+ children', tags: ['C7'] },
  {
    id: 'C8:exclusion-computed',
    description: 'exclusion: computed base − computed subtract',
    tags: ['C8'],
  },
  {
    id: 'C8:exclusion-blended',
    description: 'exclusion with a direct base ([user] but not X)',
    tags: ['C8'],
  },
  // Phase 4 — TTU + nesting (C9–C11).
  { id: 'C9:ttu-arrow', description: 'tuple-to-userset arrow (viewer from parent)', tags: ['C9'] },
  {
    id: 'C10:ttu-union',
    description: 'union of a direct base and a TTU arrow ([user] or viewer from parent)',
    tags: ['C10'],
  },
  {
    id: 'C11:nested-set-ops',
    description: 'a set operator nested inside another ((a or b) and c)',
    tags: ['C11'],
  },
];

export function cellIds(): readonly string[] {
  return COVERAGE_CELLS.map((cell) => cell.id);
}
