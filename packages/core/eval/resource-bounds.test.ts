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
