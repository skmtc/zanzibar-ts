import { assertEquals } from '@std/assert';
import type { TestSuite } from '@/ir/types.ts';
import { edgeCases } from '@/corpus/edge.ts';
import { validateAndLintSuite } from '@/ir/scope-lint.ts';
import { runDifferential, runGolden } from '@/run/runner.ts';
import { ReferenceDriver } from '@/driver/reference.ts';
import { OpenFgaDriver } from '@/driver/openfga.ts';
import { oraclesEnabled } from '@/run/oracles-enabled.ts';

const suite: TestSuite = { tests: edgeCases };

Deno.test('edge cases validate + scope-lint', () => {
  assertEquals(validateAndLintSuite(suite).ok, true);
});

Deno.test('edge cases: reference matches hand-authored expectations (offline)', async () => {
  const report = await runGolden(suite, new ReferenceDriver());
  assertEquals(report.failures, []);
});

if (oraclesEnabled()) {
  Deno.test('edge cases: openfga ↔ reference differential', async () => {
    const report = await runDifferential(suite, [new OpenFgaDriver(), new ReferenceDriver()]);
    assertEquals(report.failures, []);
  });
}
