// The secret weapon (CHECKLIST §3.6a/§3.6c): real `check` / `listObjects` == reference, over random
// valid C1–C8 scenarios, looped to the 1000-seed floor. The reference oracle (conformance) interprets
// OpenFGA JSON independently; ours resolves via the engine. Any divergence fails here, loudly.
//
// This is a `core → conformance` import IN A TEST (the reference + the input generator) — allowed; the
// honest-oracle boundary forbids the *engine* runtime from importing conformance, not the test suite.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import { arbScenario } from '@zanzibar-ts/conformance/generate/arbitraries';
import {
  buildReferenceModel,
  check as referenceCheck,
  expand as referenceExpand,
  listObjects as referenceListObjects,
  listUsers as referenceListUsers,
} from '@zanzibar-ts/conformance/reference/evaluate';
import { ReferenceStore } from '@zanzibar-ts/conformance/reference/store';
import { expandTreesEqual } from '@zanzibar-ts/conformance/normalize/expand';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';
import { MemoryStore } from '#store/memory.ts';
import { parseObjectRef } from '#tuple/tuple.ts';
import { DEFAULT_MAX_DEPTH, DEFAULT_MAX_STEPS } from '#eval/context.ts';
import { listUsers as oursListUsers } from '#eval/list-users.ts';

const SEEDS = 1000;

test('property: ours check == reference check (1000+ random C1–C8 scenarios)', async () => {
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

test('property: ours listObjects == reference listObjects (1000+ random scenarios)', async () => {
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

test('property: ours listUsers == reference listUsers (1000+ random scenarios)', async () => {
  const docRef = parseObjectRef('document:1');
  assert(docRef.ok);
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      const built = buildModel(scenario.model);
      assert(built.ok);
      const store = new MemoryStore();
      const engine = createEngine(built.value, { store }); // engine.write parses strings into `store`
      await engine.write(
        scenario.tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })),
      );
      const oursCtx = {
        model: built.value,
        store,
        maxDepth: DEFAULT_MAX_DEPTH,
        maxSteps: DEFAULT_MAX_STEPS,
      };

      const refModel = buildReferenceModel(scenario.model);
      const refStore = new ReferenceStore();
      for (const t of scenario.tuples) refStore.write(t);
      const refCtx = { model: refModel, store: refStore };

      // The scenarios' subjects are type `user`; list that type for every checked relation.
      const relations = new Set(scenario.checks.map((q) => q.relation));
      for (const relation of relations) {
        // parseObjectRef('document:1') is constant-ok (asserted above); re-narrow inside the loop.
        if (!docRef.ok) continue;
        const ours = await oursListUsers(oursCtx, {
          object: docRef.value,
          relation,
          userType: 'user',
        });
        const ref = referenceListUsers(refCtx, {
          object: 'document:1',
          relation,
          userType: 'user',
        });
        assertEquals([...ours], [...ref], `listUsers ${relation}`);
      }
    }),
    { numRuns: SEEDS },
  );
});

test('property: ours expand canonicalizes equal to reference expand (structural)', async () => {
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
