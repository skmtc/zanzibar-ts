// ours-driver: contract suite + golden replay (CHECKLIST §3.6/§3.7). Offline (no Docker): ours runs
// the C1–C8 fixtures, the curated stream, and the edge stream in golden mode against the IR's baked
// expectations — proving check / expand / listObjects against the proven corpus.

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import {
  runCoreContract,
  runExpandStructuralContract,
} from '@zanzibar-ts/conformance/driver/contract';
import { commonCoreFixtures } from '@zanzibar-ts/conformance/fixtures/common-core';
import { curatedScenarios } from '@zanzibar-ts/conformance/corpus/curated';
import { edgeCases } from '@zanzibar-ts/conformance/corpus/edge';
import type { TestSuite } from '@zanzibar-ts/conformance/ir/types';
import { runGolden } from '@zanzibar-ts/conformance/run/runner';
import { OursDriver } from '#driver/ours.ts';

runCoreContract('ours', () => new OursDriver());
runExpandStructuralContract('ours', () => new OursDriver());

const fixtureSuite: TestSuite = { tests: commonCoreFixtures.map((f) => f.case) };

test('ours: golden replay of the C1–C8 fixtures (check/expand/listObjects)', async () => {
  const report = await runGolden(fixtureSuite, new OursDriver());
  assertEquals(report.failures, []);
});

test('ours: golden replay of the curated stream', async () => {
  const report = await runGolden({ tests: curatedScenarios }, new OursDriver());
  assertEquals(report.failures, []);
});

test('ours: golden replay of the edge stream', async () => {
  const report = await runGolden({ tests: edgeCases }, new OursDriver());
  assertEquals(report.failures, []);
});
