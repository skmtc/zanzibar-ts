// §9.7 — resource exhaustion & asymptotic bounds (docs/08 §4.5). An authorization engine is a DoS surface:
// a hostile model or tuple graph that makes a check blow up (exponential resolution, unbounded memory, or
// non-termination) is an availability attack. The G6 perf gate bounds the step count for the CURATED corpus
// at a single size; this measures GROWTH across sizes (the asymptotic claim memoization rests on) and fuzzes
// pathological shapes. Offline.

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';
import { CollectingTracer } from '#eval/trace.ts';

type Meta = { directly_related_user_types: readonly { type: string }[] };

/** `rN = union(computed r_{N-1}, computed r_{N-1})` — each level references the prior TWICE, so a naive
 * resolver explores 2^N paths; memoization must collapse it to O(N). Depth of the chain = N (≤ the cap). */
function diamondModel(n: number): OpenFgaJsonModel {
  const relations: Record<string, OpenFgaUserset> = { r0: { this: {} } };
  const meta: Record<string, Meta> = { r0: { directly_related_user_types: [{ type: 'user' }] } };
  for (let i = 1; i <= n; i++) {
    const prev: OpenFgaUserset = { computedUserset: { relation: `r${i - 1}` } };
    relations[`r${i}`] = { union: { child: [prev, prev] } };
  }
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations,
        metadata: { relations: meta },
      },
    ],
  };
}

async function resolvesFor(model: OpenFgaJsonModel, relation: string): Promise<number> {
  const built = buildModel(model);
  assert(built.ok, built.ok ? '' : built.error.message);
  const tracer = new CollectingTracer();
  const engine = createEngine(built.value, { tracer });
  await engine.write([{ object: 'document:d', relation: 'r0', subject: 'user:x' }]);
  const r = await engine.check({ object: 'document:d', relation, subject: 'user:x' });
  assert(r.ok && r.value === true, 'the diamond top should resolve true via the base');
  return tracer.stats.resolves;
}

test('§9.7 asymptotic: a diamond-explosion model resolves LINEARLY, not exponentially (memo collapse)', async () => {
  const sizes = [4, 8, 12, 16, 20];
  const counts: number[] = [];
  for (const n of sizes) counts.push(await resolvesFor(diamondModel(n), `r${n}`));

  // Linear: each level adds a small constant of fresh resolutions. 2^20 ≈ 1e6 would be exponential.
  for (let i = 0; i < sizes.length; i++) {
    assert(
      counts[i]! <= 3 * (sizes[i]! + 1),
      `N=${sizes[i]}: ${
        counts[i]
      } fresh resolutions exceeds the linear bound — memoization regressed`,
    );
  }
  // Growth is linear, not super-linear: 5× the size ⇒ ≈5× the work, not 2^(5×).
  assert(counts.at(-1)! / counts[0]! < 8, `growth ${counts[0]}→${counts.at(-1)} is super-linear`);
});

test('§9.7 a deep computed chain past the depth cap TERMINATES with an error (no stack overflow/hang)', async () => {
  // r0..r40 chained by computedUserset; checking r40 needs 40 hops > the cap (25) ⇒ a clean error.
  const built = buildModel(diamondModel(40));
  assert(built.ok);
  const engine = createEngine(built.value);
  await engine.write([{ object: 'document:d', relation: 'r0', subject: 'user:x' }]);
  const r = await engine.check({ object: 'document:d', relation: 'r40', subject: 'user:x' });
  assert(
    !r.ok && r.error === 'max_depth_exceeded',
    `expected depth fence, got ${JSON.stringify(r)}`,
  );
});

test('§9.7 huge fan-in (10k direct subjects) stays bounded (check + listObjects terminate fast)', async () => {
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations: { viewer: { this: {} } },
        metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
      },
    ],
  };
  const built = buildModel(model);
  assert(built.ok);
  const tracer = new CollectingTracer();
  const engine = createEngine(built.value, { tracer });
  const N = 10_000;
  await engine.write(
    Array.from({ length: N }, (_, i) => ({
      object: 'document:d',
      relation: 'viewer',
      subject: `user:u${i}`,
    })),
  );
  const hit = await engine.check({
    object: 'document:d',
    relation: 'viewer',
    subject: 'user:u9999',
  });
  const miss = await engine.check({
    object: 'document:d',
    relation: 'viewer',
    subject: 'user:zzz',
  });
  assert(hit.ok && hit.value === true);
  assert(miss.ok && miss.value === false);
  // A single direct relation ⇒ one fresh resolution per check, regardless of fan-in (store iterates; the
  // RESOLVER does not branch). A blowup here would mean fan-in leaks into resolution count.
  assert(
    tracer.stats.resolves <= 2,
    `fan-in leaked into resolution count: ${tracer.stats.resolves}`,
  );
});

// DoS fuzz: random diamond depth + a random extra fan-out level. Every check must stay within a generous
// LINEAR step bound — a memoization regression (or the §9.3a fix breaking acyclic caching) would explode it.
const arbDepth = fc.integer({ min: 1, max: 22 });

test('§9.7 DoS fuzz: random pathological depths never exceed a linear resolution bound', async () => {
  await fc.assert(
    fc.asyncProperty(arbDepth, async (n) => {
      const resolves = await resolvesFor(diamondModel(n), `r${n}`);
      assert(
        resolves <= 3 * (n + 1),
        `N=${n}: ${resolves} fresh resolutions — exponential blowup (DoS)`,
      );
    }),
    { numRuns: 100 },
  );
});

// §9.7 CYCLIC counterpart to the diamond above. The diamond is ACYCLIC, so memoization collapses it — which
// is exactly why it passes and why it never covered this shape. Add one back-edge and §9.3a's soundness rule
// (memoize only when `lowlink >= depth`) suppresses caching for every node whose subtree touches the open
// cycle, so the branching walk re-explores subtrees and grows 2^k. Measured before the work fence existed:
// k=12 → 6,144 resolutions, k=16 → 98,304 (0.7s), k=18 → 393,216 (2.9s) — doubling per level, with the depth
// cap alone permitting ~5·10^7. The `maxSteps` budget is what bounds it regardless of graph shape.
const NESTED_GROUPS: OpenFgaJsonModel = {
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
  ],
};

/** A k-level doubling ladder over `group#member`; `cyclic` closes it with a back-edge to the root. */
function ladderTuples(k: number, cyclic: boolean) {
  const tuples: { object: string; relation: string; subject: string }[] = [];
  for (let i = 0; i < k; i++) {
    for (const src of ['a', 'b']) {
      for (const dst of ['a', 'b']) {
        tuples.push({
          object: `group:${src}${i}`,
          relation: 'member',
          subject: `group:${dst}${i + 1}#member`,
        });
      }
    }
  }
  if (cyclic) {
    tuples.push({ object: `group:a${k}`, relation: 'member', subject: 'group:a0#member' });
  }
  return tuples;
}

test('§9.7 a CYCLIC doubling ladder is fenced by the work budget, not left to run 2^k', async () => {
  const built = buildModel(NESTED_GROUPS);
  assert(built.ok);
  const tracer = new CollectingTracer();
  // maxDepth is raised so the DEPTH fence cannot be what stops this — the point is that the work fence does.
  const engine = createEngine(built.value, { tracer, maxDepth: 100, maxSteps: 5_000 });
  await engine.write(ladderTuples(20, true));

  const r = await engine.check({
    object: 'group:a0',
    relation: 'member',
    subject: 'user:nobody',
  });
  assert(
    !r.ok && r.error === 'max_depth_exceeded',
    `expected the work fence, got ${JSON.stringify(r)}`,
  );
  // The fence is what stopped it: work stayed at the budget instead of running to 2^20 ≈ 1e6.
  assert(
    tracer.stats.resolves <= 5_000,
    `work budget did not bound the walk: ${tracer.stats.resolves} resolutions`,
  );
});

test('§9.7 the work budget does not disturb an ACYCLIC graph of the same size', async () => {
  const built = buildModel(NESTED_GROUPS);
  assert(built.ok);
  const tracer = new CollectingTracer();
  const engine = createEngine(built.value, { tracer, maxDepth: 100, maxSteps: 5_000 });
  await engine.write(ladderTuples(20, false)); // same 80 tuples, no back-edge

  const r = await engine.check({
    object: 'group:a0',
    relation: 'member',
    subject: 'user:nobody',
  });
  assert(r.ok && r.value === false, `expected a clean deny, got ${JSON.stringify(r)}`);
  // Memoization collapses the acyclic ladder to ~2 resolutions per level — nowhere near the budget.
  assert(
    tracer.stats.resolves <= 3 * 21,
    `acyclic ladder should stay linear, got ${tracer.stats.resolves}`,
  );
});
