import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { TestSuite } from '#ir/types.ts';
import type { BakedGoldens } from '#golden/bake.ts';
import { ReferenceDriver } from '#driver/reference.ts';
import { runGolden } from '#run/runner.ts';
import goldenJson from './common-core.golden.json' with { type: 'json' };
import ttuGoldenJson from './ttu.golden.json' with { type: 'json' };

// `as` is fine in tests; the JSON was produced by the typed baker.
const golden = goldenJson as unknown as BakedGoldens;
const ttuGolden = ttuGoldenJson as unknown as BakedGoldens;

test('goldens carry a version stamp + provenance', () => {
  assertEquals(golden.source, 'openfga');
  assert(golden.stamp.openfga.length > 0);
  assert(golden.stamp.syntaxTransformer.length > 0);
});

test('goldens: OpenFGA-baked C1–C8 replay against the reference offline (no Docker)', async () => {
  const report = await runGolden(golden.suite, new ReferenceDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 12);
});

test('goldens: OpenFGA-baked C9–C11 (TTU) replay against the reference offline', async () => {
  assertEquals(ttuGolden.source, 'openfga');
  const report = await runGolden(ttuGolden.suite, new ReferenceDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 12);
});

test('goldens: a corrupted golden expectation fails replay (drift guard)', async () => {
  const corrupted: TestSuite = JSON.parse(JSON.stringify(golden.suite));
  const checks = corrupted.tests[1]?.stages[0]?.checkAssertions; // C2 has check assertions
  assert(checks !== undefined && checks.length > 0);
  // Mutate the cloned (plain) data: flip the first expectation.
  const flipped = checks[0]?.expectation === 'true' ? 'false' : 'true';
  Object.assign(checks[0] ?? {}, { expectation: flipped });
  const report = await runGolden(corrupted, new ReferenceDriver());
  assert(report.failures.length > 0);
});
