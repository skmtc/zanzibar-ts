// Workers CPU-budget gate (CHECKLIST §6.3). The deploy target is edge/in-process with a capped CPU
// budget, so we assert that resolution WORK (resolution-step count — the CPU proxy, deterministic
// unlike wall-clock) stays bounded across the realistic curated corpus and a pathological model. The
// latency NUMBERS live in `core/bench/eval.bench.ts`; the budget GATE is here. Offline, no Docker.

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@zanzibar-ts/model/openfga-model';
import { curatedScenarios } from '@zanzibar-ts/conformance/corpus/curated';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';
import { CollectingTracer } from '#eval/trace.ts';

const THIS: OpenFgaUserset = { this: {} };
const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });

test('budget: the whole curated corpus resolves within a bounded step count', async () => {
  let steps = 0;
  let checks = 0;
  for (const scenario of curatedScenarios) {
    const stage = scenario.stages[0];
    if (stage === undefined || !('json' in stage.model)) continue;
    const built = buildModel(stage.model.json);
    assert(built.ok);
    const tracer = new CollectingTracer();
    const engine = createEngine(built.value, { tracer });
    await engine.write(
      stage.tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })),
    );
    for (const a of stage.checkAssertions ?? []) {
      await engine.check({
        object: a.tuple.object,
        relation: a.tuple.relation,
        subject: a.tuple.user,
      });
      checks += 1;
    }
    steps += tracer.stats.total;
  }
  // Generous ceiling: real role-cascade checks resolve in a handful of steps each. A blow-up (lost
  // memo, runaway recursion) would smash through this long before it became a latency problem.
  assert(checks > 0);
  assert(
    steps < 50 * checks,
    `curated resolution work too high: ${steps} steps over ${checks} checks`,
  );
});

test('budget: a wide+deep model stays within the depth cap and a bounded step count', async () => {
  // 20 relations, each a union of the previous two computed relations — broad fan-in over depth.
  const relations: Record<string, OpenFgaUserset> = { r0: THIS, r1: THIS };
  for (let i = 2; i <= 20; i++) {
    relations[`r${i}`] = { union: { child: [computed(`r${i - 1}`), computed(`r${i - 2}`)] } };
  }
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations,
        metadata: {
          relations: {
            r0: { directly_related_user_types: [{ type: 'user' }] },
            r1: { directly_related_user_types: [{ type: 'user' }] },
          },
        },
      },
    ],
  };
  const built = buildModel(model);
  assert(built.ok);
  const tracer = new CollectingTracer();
  const engine = createEngine(built.value, { tracer });
  // No grant ⇒ the FALSE path evaluates every union child → without memo this fans out badly.
  const r = await engine.check({ object: 'document:1', relation: 'r20', subject: 'user:nobody' });
  assert(r.ok && r.value === false);

  const { resolves, maxDepth } = tracer.stats;
  assert(resolves <= 21, `expected ≤21 resolutions (one per relation), got ${resolves}`); // memo bounds it
  assert(maxDepth <= 25, `depth ${maxDepth} exceeded the cap`);
});
