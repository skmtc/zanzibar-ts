import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import type { TestSuite } from '#ir/types.ts';
import { edgeCases } from '#corpus/edge.ts';
import { validateAndLintSuite } from '#ir/scope-lint.ts';
import { runDifferential, runGolden } from '#run/runner.ts';
import { ReferenceDriver } from '#driver/reference.ts';
import { OpenFgaDriver } from '#driver/openfga.ts';
import { oraclesEnabled } from '#run/oracles-enabled.ts';

const suite: TestSuite = { tests: edgeCases };

test('edge cases validate + scope-lint', () => {
  assertEquals(validateAndLintSuite(suite).ok, true);
});

test('edge cases: reference matches hand-authored expectations (offline)', async () => {
  const report = await runGolden(suite, new ReferenceDriver());
  assertEquals(report.failures, []);
});

if (oraclesEnabled()) {
  test('edge cases: openfga ↔ reference differential', async () => {
    const report = await runDifferential(suite, [new OpenFgaDriver(), new ReferenceDriver()]);
    assertEquals(report.failures, []);
  });
}
