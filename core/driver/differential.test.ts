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
import { SpiceDbDriver } from '@zts/conformance/driver/spicedb';
import { DatalogDriver } from '@zts/conformance/driver/datalog';
import { hasSchemaCycle } from '@zts/conformance/ir/model-cycle';
import { oraclesEnabled } from '@zts/conformance/run/oracles-enabled';
import type { TestCase } from '@zts/conformance/ir/types';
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

// Cyclic-schema cases are EXCLUDED from the SpiceDB comparison (matrix §5): self-referential models
// terminate-to-false in OpenFGA + our reference but error under SpiceDB's dispatch — a documented
// by-design divergence, not a bug. The three-way (reference/openfga/ours) above still covers them.
const stageCyclic = (testCase: TestCase): boolean =>
  testCase.stages.some((s) => 'json' in s.model && hasSchemaCycle(s.model.json));

const acyclic = (suite: TestSuite): TestSuite => ({
  tests: suite.tests.filter((t) => !stageCyclic(t)),
});

// Model-evolution cases (a stage REPLACES/narrows the model — matrix §8.8) are additionally excluded from
// the SpiceDB leg: SpiceDB enforces schema↔relationship referential integrity and REFUSES to narrow or drop
// a relation while relationships exist ("cannot remove allowed type … as a relationship exists"). OpenFGA
// permits it and ignores the orphaned tuples at query time — a documented by-design divergence (matrix §5).
// The offline three-way [reference, ours, datalog] AND the OpenFGA-baked golden replays still cover them.
const hasModelEvolution = (testCase: TestCase): boolean =>
  new Set(testCase.stages.map((s) => ('json' in s.model ? JSON.stringify(s.model.json) : '')))
    .size >
    1;

const liveEligible = (suite: TestSuite): TestSuite => ({
  tests: suite.tests.filter((t) => !stageCyclic(t) && !hasModelEvolution(t)),
});

// Offline three-way [reference, ours, datalog] — runs EVERY commit (no Docker). The Datalog oracle
// (CHECKLIST §8.4) is a third, paradigm-independent interpreter: bottom-up stratified fixpoint vs the
// top-down recursion shared by ours + the reference. It corroborates check + listObjects (it is
// flattened-mode, so the runner skips its expand-tree shape — matrix §5, same as SpiceDB). Cyclic-schema
// cases are excluded for parity with the live lane (the structural three-way still covers them).
for (const { label, suite } of allStreams) {
  const filtered = acyclic(suite);
  Deno.test(`offline differential [reference, ours, datalog]: ${label}`, async () => {
    const report = await runDifferential(filtered, [
      new ReferenceDriver(),
      new OursDriver(),
      new DatalogDriver(),
    ]);
    assertEquals(report.failures, []);
    assert(report.total > 0);
  });
}

if (oraclesEnabled()) {
  // Five-way corroboration (CHECKLIST §5.4 + §8.4): reference / openfga / ours / spicedb / datalog.
  // SpiceDB + Datalog join as independent oracles on check + listObjects (the portable signals); both
  // are flattened-mode, so the runner skips their expand-tree shape (a documented divergence, matrix §5).
  for (const { label, suite } of allStreams) {
    const filtered = liveEligible(suite);
    const excluded = suite.tests.length - filtered.tests.length;
    Deno.test(`five-way differential [reference, openfga, ours, spicedb, datalog]: ${label} (${excluded} fenced: cyclic + model-evolution)`, async () => {
      const report = await runDifferential(filtered, [
        new ReferenceDriver(),
        new OpenFgaDriver(),
        new OursDriver(),
        new SpiceDbDriver(),
        new DatalogDriver(),
      ]);
      assertEquals(report.failures, []);
    });
  }

  // Model-evolution cases (matrix §8.8): SpiceDB can't participate (schema referential integrity), but the
  // CANONICAL engine CAN — OpenFGA posts a new model version to the same store and ignores orphaned tuples.
  // A FOUR-way [reference, openfga, ours, datalog] validates live model evolution against OpenFGA itself
  // (the offline three-way + baked replays already cover them; this adds the live canonical leg).
  const evolutionCases = imported.tests.filter(hasModelEvolution);
  Deno.test(`four-way differential [reference, openfga, ours, datalog]: model-evolution cases (${evolutionCases.length})`, async () => {
    assert(evolutionCases.length > 0, 'expected model-evolution cases in the imported corpus');
    const report = await runDifferential({ tests: evolutionCases }, [
      new ReferenceDriver(),
      new OpenFgaDriver(),
      new OursDriver(),
      new DatalogDriver(),
    ]);
    assertEquals(report.failures, []);
    assert(report.total > 0);
  });
}
