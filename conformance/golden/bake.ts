// Golden baking (CHECKLIST §1.6). Run a corpus through a CANONICAL driver (OpenFGA) and capture its
// results as the expected values — producing a version-stamped golden artifact. The offline fast lane
// then replays the goldens against the independent reference (runGolden), so `reference == OpenFGA` is
// verified every commit WITHOUT Docker. Lives in conformance.

import type {
  CheckAssertion,
  ExpandAssertion,
  ListObjectsAssertion,
  Stage,
  TestCase,
  TestSuite,
} from '@/ir/types.ts';
import type { Driver } from '@/driver/types.ts';
import { toCheckTriState } from '@/normalize/compare.ts';
import { sortUnique } from '@/normalize/order.ts';

export interface VersionStamp {
  readonly openfga: string;
  readonly syntaxTransformer: string;
}

export interface BakedGoldens {
  readonly stamp: VersionStamp;
  /** Provenance: which driver produced the expectations (the canonical engine). */
  readonly source: string;
  readonly suite: TestSuite;
}

/** Re-derive every assertion's expectation from `driver`, returning a stamped golden suite. */
export async function bakeGoldens(
  suite: TestSuite,
  driver: Driver,
  stamp: VersionStamp,
): Promise<BakedGoldens> {
  const tests: TestCase[] = [];
  for (const testCase of suite.tests) {
    const first = testCase.stages[0];
    if (first === undefined || !('json' in first.model)) {
      throw new Error(`bake: case "${testCase.name}" needs a json model`);
    }
    await driver.reset();
    await driver.loadModel(first.model.json);
    const stages: Stage[] = [];
    for (const stage of testCase.stages) {
      await driver.writeTuples(stage.tuples);
      stages.push({
        ...stage,
        checkAssertions: await bakeChecks(driver, stage.checkAssertions ?? []),
        listObjectsAssertions: await bakeListObjects(driver, stage.listObjectsAssertions ?? []),
        expandAssertions: await bakeExpands(driver, stage.expandAssertions ?? []),
      });
    }
    tests.push({ ...testCase, stages });
  }
  return { stamp, source: driver.name, suite: { tests } };
}

async function bakeChecks(
  driver: Driver,
  assertions: readonly CheckAssertion[],
): Promise<CheckAssertion[]> {
  const out: CheckAssertion[] = [];
  for (const a of assertions) {
    out.push({ tuple: a.tuple, expectation: toCheckTriState(await driver.check(a.tuple)) });
  }
  return out;
}

async function bakeListObjects(
  driver: Driver,
  assertions: readonly ListObjectsAssertion[],
): Promise<ListObjectsAssertion[]> {
  const out: ListObjectsAssertion[] = [];
  for (const a of assertions) {
    const r = await driver.listObjects(a.request);
    out.push({ request: a.request, expectation: r.ok ? sortUnique(r.value) : 'error' });
  }
  return out;
}

async function bakeExpands(
  driver: Driver,
  assertions: readonly ExpandAssertion[],
): Promise<ExpandAssertion[]> {
  const out: ExpandAssertion[] = [];
  for (const a of assertions) {
    const r = await driver.expand(a.request);
    out.push({ request: a.request, expectation: r.ok ? r.value : 'error' });
  }
  return out;
}
