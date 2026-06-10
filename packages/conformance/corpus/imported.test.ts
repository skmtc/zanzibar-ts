import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { TestSuite } from '#ir/types.ts';
import importedJson from './imported.json' with { type: 'json' };
import { ReferenceDriver } from '#driver/reference.ts';
import { OpenFgaDriver } from '#driver/openfga.ts';
import { runDifferential, runGolden } from '#run/runner.ts';
import { oraclesEnabled } from '#run/oracles-enabled.ts';
import { importConsolidated } from './import-consolidated.ts';

const imported = importedJson as unknown as TestSuite;

test('imported corpus is non-trivial', () => {
  assert(imported.tests.length >= 30, `only ${imported.tests.length} cases`);
});

test('importer maps a consolidated case to IR', () => {
  const yaml = `tests:
  - name: t
    stages:
      - model: |
          model
            schema 1.1
          type user
          type document
            relations
              define viewer: [user]
        tuples:
          - object: document:1
            relation: viewer
            user: user:anne
        checkAssertions:
          - tuple: {object: document:1, relation: viewer, user: user:anne}
            expectation: true`;
  const suite = importConsolidated(yaml);
  assertEquals(suite.tests.length, 1);
  assertEquals(suite.tests[0]?.stages[0]?.checkAssertions?.[0]?.expectation, 'true');
});

// The headline for 2.1: the reference reproduces OpenFGA's baked answers on the real corpus, offline.
test('imported C1–C8: reference matches the corpus baked expectations (offline)', async () => {
  const report = await runGolden(imported, new ReferenceDriver());
  assertEquals(report.failures, [], `${report.failures.length}/${report.total} failed`);
});

if (oraclesEnabled()) {
  test('imported C1–C8: openfga ↔ reference differential', async () => {
    const report = await runDifferential(imported, [new OpenFgaDriver(), new ReferenceDriver()]);
    assertEquals(report.failures, []);
  });
}
