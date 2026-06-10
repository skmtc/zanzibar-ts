// Rich-generator property (CHECKLIST §8.7 generator diversity). The C1–C8 and TTU property lanes each
// fuzz one narrow shape; this fuzzes a deliberately RICH schema (multiple types, userset subjects,
// recursion, the arrow, and a deeply nested difference-of-union) so construct INTERACTIONS get exercised
// — a banned user who is also a group member that grants editor via a parent folder, etc. ours must
// equal the reference on check + listObjects over every generated query, 1000 seeds.
//
// `core → conformance` import IN A TEST (reference + generator) — allowed; the honest-oracle boundary
// forbids the engine RUNTIME from importing conformance, not the test suite. Offline; fast lane.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import { arbRichScenario } from '@zanzibar-ts/conformance/generate/arbitraries';
import {
  buildReferenceModel,
  check as referenceCheck,
  listObjects as referenceListObjects,
} from '@zanzibar-ts/conformance/reference/evaluate';
import { ReferenceStore } from '@zanzibar-ts/conformance/reference/store';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';

const SEEDS = 1000;

test('property (rich): ours == reference on a multi-type/recursive/arrow/nested model (1000 seeds)', async () => {
  await fc.assert(
    fc.asyncProperty(arbRichScenario, async (scenario) => {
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
        assert(ours.ok, `ours errored on ${q.object}#${q.relation}@${q.user}`);
        assertEquals(
          ours.value,
          referenceCheck(refCtx, { object: q.object, relation: q.relation, subject: q.user }),
          `check ${q.object}#${q.relation}@${q.user}`,
        );
      }

      for (const q of scenario.listObjects) {
        const ours = await engine.listObjects({
          subject: q.user,
          type: q.type,
          relation: q.relation,
        });
        assert(ours.ok, `ours listObjects errored on ${q.type}#${q.relation}@${q.user}`);
        assertEquals(
          [...ours.value],
          [
            ...referenceListObjects(refCtx, {
              subject: q.user,
              type: q.type,
              relation: q.relation,
            }),
          ],
          `listObjects ${q.type}#${q.relation}@${q.user}`,
        );
      }
    }),
    { numRuns: SEEDS },
  );
});
