// `listObjects` (reverse) — CHECKLIST §3.6c. Candidate set = objects of the requested type that
// appear in any tuple (derived from the store's object index); each candidate is admitted iff
// `check(object, relation, subject)` resolves true. This makes the definitional cross-check hold by
// construction (`listObjects == { o : check(o) }`) and the `real == reference` property exact — the
// reference uses the same brute-force candidate-then-check shape. A tighter reverse-index walk is a
// Phase 6 (performance) concern; the corpus stays well under the result-limit cap.

import type { Subject } from '@/tuple/types.ts';
import { serializeObjectRef } from '@/tuple/tuple.ts';
import { sortUnique } from '@/order.ts';
import { newQueryState, resolveCheck } from '@/eval/check.ts';
import type { EvalCtx } from '@/eval/context.ts';

export async function listObjects(
  ctx: EvalCtx,
  request: { subject: Subject; type: string; relation: string },
): Promise<readonly string[]> {
  const matched: string[] = [];
  for (const object of await ctx.store.objectsOfType(request.type)) {
    // Fresh per-candidate query state — candidates do not share memo/cycle bookkeeping.
    if (await resolveCheck(ctx, object, request.relation, request.subject, newQueryState(), 0)) {
      matched.push(serializeObjectRef(object));
    }
  }
  return sortUnique(matched);
}
