// The secret weapon (CHECKLIST §3.6a/§3.6c): real `check` / `listObjects` == reference, over random
// valid C1–C8 scenarios, looped to the 1000-seed floor. The reference oracle (conformance) interprets
// OpenFGA JSON independently; ours resolves via the engine. Any divergence fails here, loudly.
//
// This is a `core → conformance` import IN A TEST (the reference + the input generator) — allowed; the
// honest-oracle boundary forbids the *engine* runtime from importing conformance, not the test suite.

import { assert, assertEquals } from '@std/assert';
import fc from 'fast-check';
import { arbScenario } from '@zts/conformance/generate/arbitraries';
import {
  buildReferenceModel,
  check as referenceCheck,
  expand as referenceExpand,
  listObjects as referenceListObjects,
} from '@zts/conformance/reference/evaluate';
import { ReferenceStore } from '@zts/conformance/reference/store';
import { expandTreesEqual } from '@zts/conformance/normalize/expand';
import { buildModel } from '@/model/build.ts';
import { createEngine } from '@/engine.ts';

const SEEDS = 1000;

Deno.test('property: ours check == reference check (1000+ random C1–C8 scenarios)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      // ours
      const built = buildModel(scenario.model);
      assert(built.ok, built.ok ? '' : built.error.message);
      const engine = createEngine(built.value);
      await engine.write(
        scenario.tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })),
      );

      // reference
      const refModel = buildReferenceModel(scenario.model);
      const refStore = new ReferenceStore();
      for (const t of scenario.tuples) refStore.write(t);
      const refCtx = { model: refModel, store: refStore };

      for (const q of scenario.checks) {
        const ours = await engine.check({
          object: 'document:1',
          relation: q.relation,
          subject: q.user,
        });
        const ref = referenceCheck(refCtx, {
          object: 'document:1',
          relation: q.relation,
          subject: q.user,
        });
        assert(ours.ok, `ours errored on ${q.relation}@${q.user}`);
        assertEquals(ours.value, ref, `check ${q.relation}@${q.user}`);
      }
    }),
    { numRuns: SEEDS },
  );
});

Deno.test('property: ours listObjects == reference listObjects (1000+ random scenarios)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      const built = buildModel(scenario.model);
      assert(built.ok);
      const engine = createEngine(built.value);
      await engine.write(
        scenario.tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })),
      );

      const refModel = buildReferenceModel(scenario.model);
      const refStore = new ReferenceStore();
      for (const t of scenario.tuples) refStore.write(t);
      const refCtx = { model: refModel, store: refStore };

      for (const q of scenario.checks) {
        const ours = await engine.listObjects({
          subject: q.user,
          type: 'document',
          relation: q.relation,
        });
        const ref = referenceListObjects(refCtx, {
          subject: q.user,
          type: 'document',
          relation: q.relation,
        });
        assert(ours.ok);
        assertEquals([...ours.value], [...ref], `listObjects ${q.relation}@${q.user}`);
      }
    }),
    { numRuns: SEEDS },
  );
});

Deno.test('property: ours expand canonicalizes equal to reference expand (structural)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      const built = buildModel(scenario.model);
      assert(built.ok);
      const engine = createEngine(built.value);
      await engine.write(
        scenario.tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })),
      );

      const refModel = buildReferenceModel(scenario.model);
      const refStore = new ReferenceStore();
      for (const t of scenario.tuples) refStore.write(t);
      const refCtx = { model: refModel, store: refStore };

      // expand every relation in the model on the single object.
      for (const def of scenario.model.type_definitions) {
        if (def.type !== 'document') continue;
        for (const relation of Object.keys(def.relations ?? {})) {
          const ours = await engine.expand({ object: 'document:1', relation });
          const ref = referenceExpand(refCtx, { object: 'document:1', relation });
          assert(ours.ok, `ours expand errored on ${relation}`);
          assert(
            expandTreesEqual(ours.value, ref),
            `expand ${relation}: ${JSON.stringify(ours.value)} != ${JSON.stringify(ref)}`,
          );
        }
      }
    }),
    { numRuns: SEEDS },
  );
});
