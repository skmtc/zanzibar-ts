// Three-way agreement (CHECKLIST §3.7 exit gate). Offline: ours replays the imported OpenFGA corpus
// and the OpenFGA-baked common-core goldens in golden mode (no Docker) — grounding ours in answers a
// live OpenFGA produced. Live (ORACLES=1): {reference, openfga, ours} must agree across every stream.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { TestSuite } from '@zanzibar-ts/conformance/ir/types';
import type { BakedGoldens } from '@zanzibar-ts/conformance/golden/bake';
import { commonCoreFixtures } from '@zanzibar-ts/conformance/fixtures/common-core';
import { ttuFixtures } from '@zanzibar-ts/conformance/fixtures/ttu';
import { curatedScenarios } from '@zanzibar-ts/conformance/corpus/curated';
import { edgeCases } from '@zanzibar-ts/conformance/corpus/edge';
import { runDifferential, runGolden } from '@zanzibar-ts/conformance/run/runner';
import { ReferenceDriver } from '@zanzibar-ts/conformance/driver/reference';
import { OpenFgaDriver } from '@zanzibar-ts/conformance/driver/openfga';
import { SpiceDbDriver } from '@zanzibar-ts/conformance/driver/spicedb';
import { DatalogDriver } from '@zanzibar-ts/conformance/driver/datalog';
import { hasSchemaCycle } from '@zanzibar-ts/conformance/ir/model-cycle';
import { hasObjectDataCycle } from '@zanzibar-ts/conformance/ir/data-cycle';
import { oraclesEnabled } from '@zanzibar-ts/conformance/run/oracles-enabled';
import type { OpenFgaJsonModel, TestCase } from '@zanzibar-ts/conformance/ir/types';
import importedJson from '@zanzibar-ts/conformance/corpus/imported.json' with { type: 'json' };
import goldenJson from '@zanzibar-ts/conformance/golden/common-core.golden.json' with { type: 'json' };
import ttuGoldenJson from '@zanzibar-ts/conformance/golden/ttu.golden.json' with { type: 'json' };
import { OursDriver } from '#driver/ours.ts';

// `as` is fine in tests; both JSON blobs were produced by typed bakers/importers.
const imported = importedJson as unknown as TestSuite;
const golden = goldenJson as unknown as BakedGoldens;
const ttuGolden = ttuGoldenJson as unknown as BakedGoldens;

test('ours: golden replay of the imported OpenFGA corpus (offline)', async () => {
  const report = await runGolden(imported, new OursDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 30);
});

test('ours: golden replay of the OpenFGA-baked common-core goldens (offline)', async () => {
  const report = await runGolden(golden.suite, new OursDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 12);
});

test('ours: golden replay of the C9–C11 TTU fixtures (offline)', async () => {
  const report = await runGolden({ tests: ttuFixtures.map((f) => f.case) }, new OursDriver());
  assertEquals(report.failures, []);
  assert(report.total >= 12);
});

test('ours: golden replay of the OpenFGA-baked C9–C11 TTU goldens (offline)', async () => {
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
    .size > 1;

// Wildcard cases are ALSO excluded from the SpiceDB leg (matrix §5, the §9.5 class). SpiceDB diverges on
// wildcards two ways: it REJECTS a model where `user:*` is reached transitively through another relation
// ("wildcard relations cannot be transitively included"), and it ERRORS on a literal `user:*` QUERY subject.
// Both are by-design; OpenFGA + the offline engines handle them. Fencing ANY wildcard-bearing model is the
// simple, safe superset; the four-way below re-adds the canonical OpenFGA leg.
const modelHasWildcard = (m: OpenFgaJsonModel): boolean =>
  m.type_definitions.some((def) =>
    Object.values(def.metadata?.relations ?? {}).some((meta) =>
      (meta.directly_related_user_types ?? []).some((r) => r.wildcard !== undefined),
    ),
  );
const hasWildcard = (testCase: TestCase): boolean =>
  testCase.stages.some((s) => 'json' in s.model && modelHasWildcard(s.model.json));

// Cyclic tupleset/parent DATA (a cross-type arrow loop, e.g. module→document→folder→module) is the third
// SpiceDB exclusion: OpenFGA / reference / ours fence it (cut → terminate), but SpiceDB's arrow dispatch
// ERRORS at query time. `hasSchemaCycle` can't see it (the schema is acyclic; the TUPLES loop) and
// `hasDataCycle` is userset-only — `hasObjectDataCycle` catches the direct-object (parent) loop (matrix §5).
const hasParentDataCycle = (testCase: TestCase): boolean =>
  testCase.stages.some((s) => hasObjectDataCycle(s.tuples ?? []));

// A case OpenFGA can still run live but SpiceDB cannot (and which is NOT schema-cyclic, so OpenFGA terminates).
const spiceFenced = (t: TestCase): boolean =>
  hasModelEvolution(t) || hasWildcard(t) || hasParentDataCycle(t);

const liveEligible = (suite: TestSuite): TestSuite => ({
  tests: suite.tests.filter((t) => !stageCyclic(t) && !spiceFenced(t)),
});

// Offline three-way [reference, ours, datalog] — runs EVERY commit (no Docker). The Datalog oracle
// (CHECKLIST §8.4) is a third, paradigm-independent interpreter: bottom-up stratified fixpoint vs the
// top-down recursion shared by ours + the reference. It corroborates check + listObjects (it is
// flattened-mode, so the runner skips its expand-tree shape — matrix §5, same as SpiceDB). Cyclic-schema
// cases are excluded for parity with the live lane (the structural three-way still covers them).
for (const { label, suite } of allStreams) {
  const filtered = acyclic(suite);
  test(`offline differential [reference, ours, datalog]: ${label}`, async () => {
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
    test(`five-way differential [reference, openfga, ours, spicedb, datalog]: ${label} (${excluded} fenced: cyclic + model-evolution + wildcard + parent-data-cycle)`, async () => {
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

  // SpiceDB-fenced but OpenFGA-VALID cases (matrix §5/§8.8): model evolution (SpiceDB enforces schema↔tuple
  // referential integrity), wildcards (transitive inclusion / `user:*` query), and cyclic parent DATA. The
  // CANONICAL engine runs them all (it posts new model versions, accepts wildcards, and fences cycles to
  // terminate), so a FOUR-way [reference, openfga, ours, datalog] validates them live against OpenFGA — the
  // canonical leg the five-way had to drop. Restricted to non-schema-cyclic cases (those OpenFGA terminates;
  // the schema-cyclic ones are covered by the golden replays above). The offline three-way also covers them.
  const fencedButValid = imported.tests.filter((t) => !stageCyclic(t) && spiceFenced(t));
  test(`four-way differential [reference, openfga, ours, datalog]: SpiceDB-fenced cases (${fencedButValid.length})`, async () => {
    assert(fencedButValid.length > 0, 'expected SpiceDB-fenced cases in the imported corpus');
    const report = await runDifferential({ tests: fencedButValid }, [
      new ReferenceDriver(),
      new OpenFgaDriver(),
      new OursDriver(),
      new DatalogDriver(),
    ]);
    assertEquals(report.failures, []);
    assert(report.total > 0);
  });
}
