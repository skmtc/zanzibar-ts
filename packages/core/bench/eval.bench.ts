// Microbenchmark harness (CHECKLIST §6.2). Run with: `pnpm bench`.
// Measures `check` / `listObjects` latency over representative models. The deploy thesis is
// edge/in-process (Cloudflare Workers, capped CPU), so these numbers are a baseline to watch for
// regressions — not a pass/fail gate (the budget GATE is `core/eval/trace.test.ts`).
//
// Baseline (Apple M1 Max, Node 24, 2026-06-10) — indicative, not asserted; the published numbers
// live in docs/guide/reference/benchmarks.md:
//   check: direct grant (true)        ~2.7 µs/iter   (~372k/s)
//   check: direct miss (false)        ~2.9 µs/iter
//   check: 5-deep computed cascade    ~7.8 µs/iter   (~129k/s)
//   check: union-of-8 fan-out         ~17 µs/iter    (~58k/s)
//   listObjects: 50 objects           ~125 µs/iter   (~8k/s)
// Single-digit-µs in-process checks leave ample headroom under a Workers CPU budget.
// Re-record when the evaluator changes materially.

import { bench } from 'vitest';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { createEngine, type Engine, type TupleInput } from '#engine.ts';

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

async function engineFor(model: OpenFgaJsonModel, tuples: readonly TupleInput[]): Promise<Engine> {
  const built = buildModel(model);
  if (!built.ok) throw new Error(built.error.message);
  const engine = createEngine(built.value);
  await engine.write(tuples);
  return engine;
}

// --- direct grant ------------------------------------------------------------------------------
const direct = await engineFor(docModel({ viewer: THIS }, ['viewer']), [
  { object: 'document:1', relation: 'viewer', subject: 'user:anne' },
]);

bench('check: direct grant (true)', async () => {
  await direct.check({ object: 'document:1', relation: 'viewer', subject: 'user:anne' });
});

bench('check: direct miss (false)', async () => {
  await direct.check({ object: 'document:1', relation: 'viewer', subject: 'user:nobody' });
});

// --- deep computed cascade ---------------------------------------------------------------------
const cascadeRelations: Record<string, OpenFgaUserset> = {};
for (let i = 0; i < 5; i++) cascadeRelations[`r${i}`] = computed(`r${i + 1}`);
cascadeRelations['r5'] = THIS;
const cascade = await engineFor(docModel(cascadeRelations, ['r5']), [
  { object: 'document:1', relation: 'r5', subject: 'user:anne' },
]);

bench('check: 5-deep computed cascade', async () => {
  await cascade.check({ object: 'document:1', relation: 'r0', subject: 'user:anne' });
});

// --- union fan-out -----------------------------------------------------------------------------
const fanRelations: Record<string, OpenFgaUserset> = {};
const fanChildren: OpenFgaUserset[] = [];
const fanAssignable: string[] = [];
for (let i = 0; i < 8; i++) {
  fanRelations[`c${i}`] = THIS;
  fanAssignable.push(`c${i}`);
  fanChildren.push(computed(`c${i}`));
}
fanRelations['any'] = { union: { child: fanChildren } };
const fanout = await engineFor(docModel(fanRelations, fanAssignable), [
  { object: 'document:1', relation: 'c7', subject: 'user:anne' }, // only the last child grants
]);

bench('check: union-of-8 fan-out (last grants)', async () => {
  await fanout.check({ object: 'document:1', relation: 'any', subject: 'user:anne' });
});

// --- listObjects over many objects -------------------------------------------------------------
const listTuples: TupleInput[] = [];
for (let i = 0; i < 50; i++) {
  listTuples.push({ object: `document:${i}`, relation: 'viewer', subject: 'user:anne' });
}
const list = await engineFor(docModel({ viewer: THIS }, ['viewer']), listTuples);

bench('listObjects: 50 objects', async () => {
  await list.listObjects({ subject: 'user:anne', type: 'document', relation: 'viewer' });
});
