// Direct tests for the brute-force reference evaluator (CHECKLIST §9.3a). The reference is the honest
// oracle — "trustworthy by inspection" — but its recursion + negation handling (the §9.3a lowlink fix) was
// otherwise only exercised transitively via the differential, which has the B1 weakness (shared blind spots
// pass agreement). These pin the CORRECT answers from FIRST PRINCIPLES (least-fixpoint membership), so the
// reference is validated against independent ground truth, not just against the engines it judges.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, Tuple } from '#ir/types.ts';
import { buildReferenceModel, check, listObjects } from '#reference/evaluate.ts';
import { ReferenceStore } from '#reference/store.ts';

const MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: {
        relations: {
          member: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'document',
      relations: {
        editor: { this: {} },
        banned: { this: {} },
        viewer: {
          difference: {
            base: { computedUserset: { relation: 'editor' } },
            subtract: { computedUserset: { relation: 'banned' } },
          },
        },
      },
      metadata: {
        relations: {
          editor: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
          banned: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const REF_MODEL = buildReferenceModel(MODEL);
function ctxWith(tuples: readonly Tuple[]) {
  const store = new ReferenceStore();
  for (const t of tuples) store.write(t);
  return { model: REF_MODEL, store };
}
const chk = (
  tuples: readonly Tuple[],
  object: string,
  relation: string,
  subject: string,
): boolean => check(ctxWith(tuples), { object, relation, subject });

test('reference recursion: a self-loop group#member adds nothing', () => {
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g0#member' }, // self-loop (vacuous)
    { object: 'group:g0', relation: 'member', user: 'user:u0' },
  ];
  assertEquals(chk(tuples, 'group:g0', 'member', 'user:u0'), true); // direct grant
  assertEquals(chk(tuples, 'group:g0', 'member', 'user:u1'), false); // the self-loop grants nobody new
});

test('reference recursion: a 2-cycle propagates membership both ways', () => {
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' }, // g0 ↔ g1
    { object: 'group:g0', relation: 'member', user: 'user:u0' },
  ];
  // Least fixpoint: u0 ∈ g0#member (direct) ⇒ u0 ∈ g1#member (g1 ⊇ g0's members) and back.
  assertEquals(chk(tuples, 'group:g0', 'member', 'user:u0'), true);
  assertEquals(chk(tuples, 'group:g1', 'member', 'user:u0'), true);
  assertEquals(chk(tuples, 'group:g1', 'member', 'user:u1'), false);
});

test('reference negation-over-recursion: banned via the cycle excludes the editor (§9.3a)', () => {
  // editor = g0#member, banned = g1#member, g0 ↔ g1, g0 ∋ u0. u0 is editor AND banned ⇒ NOT viewer.
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' },
    { object: 'group:g0', relation: 'member', user: 'user:u0' },
    { object: 'document:d0', relation: 'editor', user: 'group:g0#member' },
    { object: 'document:d0', relation: 'banned', user: 'group:g1#member' },
  ];
  assertEquals(chk(tuples, 'document:d0', 'editor', 'user:u0'), true);
  assertEquals(chk(tuples, 'document:d0', 'banned', 'user:u0'), true);
  assertEquals(chk(tuples, 'document:d0', 'viewer', 'user:u0'), false); // the §9.3a bug returned true here
});

test('reference negation-over-recursion: an editor who is NOT banned IS a viewer', () => {
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' },
    { object: 'group:g0', relation: 'member', user: 'user:u0' }, // u0: editor + banned → not viewer
    { object: 'document:d0', relation: 'editor', user: 'group:g0#member' },
    { object: 'document:d0', relation: 'banned', user: 'group:g1#member' },
    { object: 'document:d0', relation: 'editor', user: 'user:u1' }, // u1: editor, not banned → viewer
  ];
  assertEquals(chk(tuples, 'document:d0', 'viewer', 'user:u0'), false);
  assertEquals(chk(tuples, 'document:d0', 'viewer', 'user:u1'), true);
});

test('reference listObjects over recursion+negation lists exactly the unbanned editors', () => {
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' },
    { object: 'group:g0', relation: 'member', user: 'user:u0' },
    { object: 'document:d0', relation: 'editor', user: 'group:g0#member' }, // u0 editor on d0
    { object: 'document:d0', relation: 'banned', user: 'group:g1#member' }, // …but banned on d0
    { object: 'document:d1', relation: 'editor', user: 'group:g0#member' }, // u0 editor on d1, not banned
  ];
  assertEquals(
    listObjects(ctxWith(tuples), { subject: 'user:u0', type: 'document', relation: 'viewer' }),
    ['document:d1'], // d0 excluded (banned), d1 included
  );
});

test('reference: a pure ungrounded cycle with no grant grants nobody (termination + correctness)', () => {
  const tuples: Tuple[] = [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' }, // cycle, no grounding
  ];
  assert(!chk(tuples, 'group:g0', 'member', 'user:u0'));
  assert(!chk(tuples, 'group:g1', 'member', 'user:u0'));
});
