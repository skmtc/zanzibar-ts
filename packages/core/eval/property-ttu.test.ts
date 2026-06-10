// TTU secret weapon (CHECKLIST §4): real == reference for the tuple-to-userset arrow, over random
// `document → folder` scenarios, looped to the 1000-seed floor. Mirrors `property.test.ts` but on the
// C9/C10 arrow model. Reference resolves the arrow independently (string-based); ours via the engine.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import { arbTtuScenario } from '@zanzibar-ts/conformance/generate/arbitraries';
import {
  buildReferenceModel,
  check as referenceCheck,
  expand as referenceExpand,
  listObjects as referenceListObjects,
} from '@zanzibar-ts/conformance/reference/evaluate';
import { ReferenceStore } from '@zanzibar-ts/conformance/reference/store';
import { expandTreesEqual } from '@zanzibar-ts/conformance/normalize/expand';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';

const SEEDS = 1000;

test('property: ours == reference for the TTU arrow (check/listObjects/expand, 1000 seeds)', async () => {
  await fc.assert(
    fc.asyncProperty(arbTtuScenario, async (scenario) => {
      const built = buildModel(scenario.model);
      assert(built.ok, built.ok ? '' : built.error.message);
      const engine = createEngine(built.value);
      await engine.write(
        scenario.tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })),
      );

      const refModel = buildReferenceModel(scenario.model);
      const refStore = new ReferenceStore();
      for (const t of scenario.tuples) refStore.write(t);
      const refCtx = { model: refModel, store: refStore };

      for (const q of scenario.checks) {
        const ours = await engine.check({
          object: q.object,
          relation: q.relation,
          subject: q.user,
        });
        const ref = referenceCheck(refCtx, {
          object: q.object,
          relation: q.relation,
          subject: q.user,
        });
        assert(ours.ok, `ours errored on ${q.object}#${q.relation}@${q.user}`);
        assertEquals(ours.value, ref, `check ${q.object}#${q.relation}@${q.user}`);
      }

      for (const lo of scenario.listObjects) {
        const ours = await engine.listObjects({
          subject: lo.user,
          type: 'document',
          relation: 'viewer',
        });
        const ref = referenceListObjects(refCtx, {
          subject: lo.user,
          type: 'document',
          relation: 'viewer',
        });
        assert(ours.ok);
        assertEquals([...ours.value], [...ref], `listObjects viewer@${lo.user}`);
      }

      // expand: document.viewer is the C10 union[this, arrow]; folder.viewer is a this leaf.
      for (const object of new Set(scenario.checks.map((c) => c.object))) {
        const ours = await engine.expand({ object, relation: 'viewer' });
        const ref = referenceExpand(refCtx, { object, relation: 'viewer' });
        assert(ours.ok, `ours expand errored on ${object}#viewer`);
        assert(
          expandTreesEqual(ours.value, ref),
          `expand ${object}#viewer: ${JSON.stringify(ours.value)} != ${JSON.stringify(ref)}`,
        );
      }
    }),
    { numRuns: SEEDS },
  );
});
