// Three-way agreement (CHECKLIST §3.7 exit gate). Offline: ours replays the imported OpenFGA corpus
// and the OpenFGA-baked common-core goldens in golden mode (no Docker) — grounding ours in answers a
// live OpenFGA produced. Live (ORACLES=1): {reference, openfga, ours} must agree across every stream.

import { assert, assertEquals } from '@std/assert';
import type { TestSuite } from '@zts/conformance/ir/types';
import type { BakedGoldens } from '@zts/conformance/golden/bake';
import { commonCoreFixtures } from '@zts/conformance/fixtures/common-core';
import { ttuFixtures } from '@zts/conformance/fixtures/ttu';
import { curatedScenarios } from '@zts/conformance/corpus/curated';
import { edgeCases } from '@zts/conformance/corpus/edge';
import { runDifferential, runGolden } from '@zts/conformance/run/runner';
import { ReferenceDriver } from '@zts/conformance/driver/reference';
import { OpenFgaDriver } from '@zts/conformance/driver/openfga';
import { oraclesEnabled } from '@zts/conformance/run/oracles-enabled';
import importedJson from '@zts/conformance/corpus/imported.json' with { type: 'json' };
import goldenJson from '@zts/conformance/golden/common-core.golden.json' with { type: 'json' };
import ttuGoldenJson from '@zts/conformance/golden/ttu.golden.json' with { type: 'json' };
import { OursDriver } from '@/driver/ours.ts';

// `as` is fine in tests; both JSON blobs were produced by typed bakers/importers.
const imported = importedJson as unknown as TestSuite;
const golden = goldenJson as unknown as BakedGoldens;
const ttuGolden = ttuGoldenJson as unknown as BakedGoldens;

Deno.test('ours: golden replay of the imported OpenFGA corpus (offline)', async () => {
  const report = await runGolden(imported, new OursDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 30);
});

Deno.test('ours: golden replay of the OpenFGA-baked common-core goldens (offline)', async () => {
  const report = await runGolden(golden.suite, new OursDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 12);
});

Deno.test('ours: golden replay of the C9–C11 TTU fixtures (offline)', async () => {
  const report = await runGolden({ tests: ttuFixtures.map((f) => f.case) }, new OursDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 12);
});

Deno.test('ours: golden replay of the OpenFGA-baked C9–C11 TTU goldens (offline)', async () => {
  const report = await runGolden(ttuGolden.suite, new OursDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 12);
});

const allStreams: readonly { readonly label: string; readonly suite: TestSuite }[] = [
  { label: 'fixtures', suite: { tests: commonCoreFixtures.map((f) => f.case) } },
  { label: 'ttu', suite: { tests: ttuFixtures.map((f) => f.case) } },
  { label: 'imported', suite: imported },
  { label: 'curated', suite: { tests: curatedScenarios } },
  { label: 'edge', suite: { tests: edgeCases } },
];

if (oraclesEnabled()) {
  for (const { label, suite } of allStreams) {
    Deno.test(`three-way differential [reference, openfga, ours]: ${label}`, async () => {
      const report = await runDifferential(suite, [
        new ReferenceDriver(),
        new OpenFgaDriver(),
        new OursDriver(),
      ]);
      assertEquals(report.failures, []);
    });
  }
}
