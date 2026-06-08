// `listUsers` (CHECKLIST §14, docs/12) — the mirror of `listObjects`. Candidate set = the DIRECT subjects of
// `userType` that appear in any tuple (the store's `directSubjectsOfType` index); each is admitted iff
// `check(object, relation, subject)` resolves true. This makes the definitional cross-check hold by
// construction (`listUsers == { s : check(s) }`) and the `ours == reference` property exact — the reference
// uses the same brute-force candidate-then-check shape. Scope v1: concrete users of one type (userset/wildcard
// filters are fenced — docs/12).

import type { ObjectRef } from '@/tuple/types.ts';
import { serializeSubject } from '@/tuple/tuple.ts';
import { sortUnique } from '@/order.ts';
import { newQueryState, resolveCheck } from '@/eval/check.ts';
import type { EvalCtx } from '@/eval/context.ts';

export async function listUsers(
  ctx: EvalCtx,
  request: { object: ObjectRef; relation: string; userType: string },
): Promise<readonly string[]> {
  const matched: string[] = [];
  for (const subject of await ctx.store.directSubjectsOfType(request.userType)) {
    // Fresh per-candidate query state — candidates do not share memo/cycle bookkeeping.
    if (await resolveCheck(ctx, request.object, request.relation, subject, newQueryState(), 0)) {
      matched.push(serializeSubject(subject));
    }
  }
  return sortUnique(matched);
}
