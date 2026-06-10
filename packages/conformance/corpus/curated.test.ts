import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { TestSuite } from '#ir/types.ts';
import { curatedScenarios } from '#corpus/curated.ts';
import { validateAndLintSuite } from '#ir/scope-lint.ts';
import { runDifferential, runGolden } from '#run/runner.ts';
import { ReferenceDriver } from '#driver/reference.ts';
import { OpenFgaDriver } from '#driver/openfga.ts';
import { oraclesEnabled } from '#run/oracles-enabled.ts';

const suite: TestSuite = { tests: curatedScenarios };

test('curated scenarios validate + scope-lint', () => {
  assertEquals(validateAndLintSuite(suite).ok, true);
});

test('every curated scenario has check (true+false), listObjects, and uses the assertion kinds', () => {
  for (const sc of curatedScenarios) {
    const stage = sc.stages[0];
    const checks = stage?.checkAssertions ?? [];
    assert(
      checks.some((c) => c.expectation === 'true'),
      `${sc.name}: no true check`,
    );
    assert(
      checks.some((c) => c.expectation === 'false'),
      `${sc.name}: no false check`,
    );
    assert((stage?.listObjectsAssertions ?? []).length > 0, `${sc.name}: no listObjects`);
  }
});

test('curated: reference matches hand-authored expectations (offline)', async () => {
  const report = await runGolden(suite, new ReferenceDriver());
  assertEquals(report.failures, []);
});

if (oraclesEnabled()) {
  test('curated: openfga ↔ reference differential', async () => {
    const report = await runDifferential(suite, [new OpenFgaDriver(), new ReferenceDriver()]);
    assertEquals(report.failures, []);
  });
}
