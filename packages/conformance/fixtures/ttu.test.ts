import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { TestSuite } from '#ir/types.ts';
import { ttuFixtures } from '#fixtures/ttu.ts';
import { validateAndLintSuite } from '#ir/scope-lint.ts';
import { runDifferential, runGolden } from '#run/runner.ts';
import { ReferenceDriver } from '#driver/reference.ts';
import { OpenFgaDriver } from '#driver/openfga.ts';
import { oraclesEnabled } from '#run/oracles-enabled.ts';

const suite: TestSuite = { tests: ttuFixtures.map((f) => f.case) };

test('C9–C11 fixtures validate + scope-lint (TTU is not a fenced construct)', () => {
  assertEquals(validateAndLintSuite(suite), { ok: true });
});

test('C9–C11: reference matches the hand-known expectations (offline)', async () => {
  const report = await runGolden(suite, new ReferenceDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 12); // checks + listObjects across C9/C10/C11
});

if (oraclesEnabled()) {
  test('C9–C11: openfga ↔ reference differential (live)', async () => {
    const report = await runDifferential(suite, [new OpenFgaDriver(), new ReferenceDriver()]);
    assertEquals(report.failures, []);
  });
}
