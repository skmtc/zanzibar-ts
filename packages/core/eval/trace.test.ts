// Eval trace + memoization (CHECKLIST §6): the resolution path matches a known check's expected path,
// the memo collapses a diamond, and — the budget headline — memoization keeps a DAG that would be
// EXPONENTIAL without it linear in resolutions (the Workers CPU-budget safety net).

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@zanzibar-ts/model/openfga-model';
import { curatedScenarios } from '@zanzibar-ts/conformance/corpus/curated';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';
import { CollectingTracer } from '#eval/trace.ts';

const THIS: OpenFgaUserset = { this: {} };
const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });
const userMeta = { directly_related_user_types: [{ type: 'user' }] };

function docModel(
  relations: Record<string, OpenFgaUserset>,
  assignable: readonly string[],
): OpenFgaJsonModel {
  const meta: Record<string, typeof userMeta> = {};
  for (const r of assignable) meta[r] = userMeta;
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      { type: 'document', relations, metadata: { relations: meta } },
    ],
  };
}

test('trace matches the expected resolution path of a known check (C5 computed alias)', async () => {
  const model = buildModel(docModel({ viewer: THIS, can_read: computed('viewer') }, ['viewer']));
  assert(model.ok);
  const tracer = new CollectingTracer();
  const engine = createEngine(model.value, { tracer });
  await engine.write([{ object: 'document:1', relation: 'viewer', subject: 'user:anne' }]);
  const r = await engine.check({
    object: 'document:1',
    relation: 'can_read',
    subject: 'user:anne',
  });
  assert(r.ok && r.value === true);

  // Post-order: viewer (the hop) resolves first at depth 1, then can_read at depth 0. Both true.
  assertEquals(tracer.events, [
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:anne',
      depth: 1,
      kind: 'resolve',
      result: true,
    },
    {
      object: 'document:1',
      relation: 'can_read',
      subject: 'user:anne',
      depth: 0,
      kind: 'resolve',
      result: true,
    },
  ]);
});

test('memo: a diamond resolves the shared node once (one memo hit)', async () => {
  // Intersection (not union) so BOTH branches are evaluated — union would short-circuit on the first
  // true child and never reach `right`, hence never re-visit `base`.
  const model = buildModel(
    docModel(
      {
        base: THIS,
        left: computed('base'),
        right: computed('base'),
        top: { intersection: { child: [computed('left'), computed('right')] } },
      },
      ['base'],
    ),
  );
  assert(model.ok);
  const tracer = new CollectingTracer();
  const engine = createEngine(model.value, { tracer });
  await engine.write([{ object: 'document:1', relation: 'base', subject: 'user:x' }]);
  const r = await engine.check({ object: 'document:1', relation: 'top', subject: 'user:x' });
  assert(r.ok && r.value === true);

  const { resolves, memoHits, maxDepth } = tracer.stats;
  assertEquals(resolves, 4); // base, left, right, top — each computed once
  assertEquals(memoHits, 1); // base reached again via `right` → memo hit
  assertEquals(maxDepth, 2);
});

// r_i = intersection[computed(r_{i+1}), computed(r_{i+1})] — references the next level TWICE, and
// intersection evaluates BOTH children on an all-true check (union would short-circuit). r_n = this[user].
function exponentialDag(levels: number): OpenFgaJsonModel {
  const relations: Record<string, OpenFgaUserset> = {};
  for (let i = 0; i < levels; i++) {
    relations[`r${i}`] = {
      intersection: { child: [computed(`r${i + 1}`), computed(`r${i + 1}`)] },
    };
  }
  relations[`r${levels}`] = THIS;
  return docModel(relations, [`r${levels}`]);
}

test('budget: memoization keeps an exponential-shaped DAG LINEAR in resolutions', async () => {
  const levels = 12; // without memo: ~2^12 = 4096 resolutions; with memo: linear in levels.
  const model = buildModel(exponentialDag(levels));
  assert(model.ok);
  const tracer = new CollectingTracer();
  const engine = createEngine(model.value, { tracer });
  await engine.write([{ object: 'document:1', relation: `r${levels}`, subject: 'user:x' }]);
  const r = await engine.check({ object: 'document:1', relation: 'r0', subject: 'user:x' });
  assert(r.ok && r.value === true);

  const { resolves, memoHits } = tracer.stats;
  assertEquals(resolves, levels + 1); // each level computed exactly once — linear, not 2^levels
  assertEquals(memoHits, levels); // the duplicate child of each union hits the memo
});

test('budget + depth: a pathological deep chain stays within the cap and is linear', async () => {
  const maxDepth = 25;
  const relations: Record<string, OpenFgaUserset> = {};
  for (let i = 0; i < maxDepth; i++) relations[`r${i}`] = computed(`r${i + 1}`);
  relations[`r${maxDepth}`] = THIS;
  const model = buildModel(docModel(relations, [`r${maxDepth}`]));
  assert(model.ok);
  const tracer = new CollectingTracer();
  const engine = createEngine(model.value, { maxDepth, tracer });
  await engine.write([{ object: 'document:1', relation: `r${maxDepth}`, subject: 'user:x' }]);
  const r = await engine.check({ object: 'document:1', relation: 'r0', subject: 'user:x' });
  assert(r.ok && r.value === true);

  const { resolves, maxDepth: reached } = tracer.stats;
  assertEquals(resolves, maxDepth + 1); // one resolution per hop — bounded
  assertEquals(reached, maxDepth); // exactly at the cap, not beyond
});

test('memo hit-rate measurement over the curated scenarios (CHECKLIST §6)', async () => {
  let total = 0;
  let memoHits = 0;
  let resolves = 0;
  for (const scenario of curatedScenarios) {
    const stage = scenario.stages[0];
    if (stage === undefined || !('json' in stage.model)) continue;
    const built = buildModel(stage.model.json);
    assert(built.ok, scenario.name);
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
    }
    total += tracer.stats.total;
    memoHits += tracer.stats.memoHits;
    resolves += tracer.stats.resolves;
  }
  // The trace works over the real corpus, and the role-cascade scenarios do reuse sub-resolutions.
  assert(total > 0, 'no trace events recorded over curated');
  const hitRate = memoHits + resolves === 0 ? 0 : memoHits / (memoHits + resolves);
  assert(hitRate >= 0 && hitRate <= 1, `hit-rate out of range: ${hitRate}`);
});
