import { assert, assertEquals } from '@std/assert';
import type { TestSuite } from '@/ir/types.ts';
import { OpenFgaDriver } from '@/driver/openfga.ts';
import { ReferenceDriver } from '@/driver/reference.ts';
import { runCoreContract } from '@/driver/contract.ts';
import { commonCoreFixtures } from '@/fixtures/common-core.ts';
import { runDifferential, runGolden } from '@/run/runner.ts';
import { oraclesEnabled } from '@/run/oracles-enabled.ts';

// All gated: registered only with ORACLES=1 (deno task test:differential) against live OpenFGA.
if (oraclesEnabled()) {
  const fixtureSuite: TestSuite = { tests: commonCoreFixtures.map((f) => f.case) };

  // OpenFGA passes the engine-agnostic contract (expand is excluded — Issues P2).
  runCoreContract('openfga', () => new OpenFgaDriver());

  // The headline: our reference's semantics match real OpenFGA on the common core.
  Deno.test('differential: openfga ↔ reference agree on C1–C8 (check + listObjects)', async () => {
    const result = await runDifferential(fixtureSuite, [
      new OpenFgaDriver(),
      new ReferenceDriver(),
    ]);
    assertEquals(result.failures, []);
    assert(result.total >= 12);
  });

  // And the fixtures' hand-known expectations hold against canonical OpenFGA (golden bake-ready).
  Deno.test('golden: openfga matches the hand-known C1–C8 expectations', async () => {
    const result = await runGolden(fixtureSuite, new OpenFgaDriver());
    assertEquals(result.failures, []);
    assert(result.passed >= 12);
  });
}
