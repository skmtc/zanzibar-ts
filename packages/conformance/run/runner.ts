// The conformance runner (CHECKLIST §1.5). Drives a corpus through a set of drivers with the per-case
// lifecycle (reset + loadModel per case, additive stages, assertions evaluated at their stage's
// state). Two modes:
//   - golden:       one driver vs the IR's baked expectations (the no-Docker fast lane).
//   - differential: cross-driver agreement (reference + openfga + … ); fenced cases are skipped.
//
// Lives in conformance (no @zanzibar-ts/core import).

import type { Driver } from '#driver/types.ts';
import type {
  ExpandAssertion,
  ListObjectsAssertion,
  Stage,
  TestCase,
  TestSuite,
} from '#ir/types.ts';
import {
  compareCheck,
  compareExpand,
  compareListObjects,
  toCheckTriState,
} from '#normalize/compare.ts';
import { idSetsEqual } from '#normalize/order.ts';
import { expandTreesEqual } from '#normalize/expand.ts';

export interface RunFailure {
  readonly case: string;
  readonly stage: number;
  readonly kind: 'check' | 'expand' | 'listObjects';
  readonly target: string;
  readonly detail: string;
}

export interface RunReport {
  readonly total: number;
  readonly passed: number;
  readonly failures: readonly RunFailure[];
}

const report = (total: number, failures: readonly RunFailure[]): RunReport => ({
  total,
  passed: total - failures.length,
  failures,
});

function listObjectsMatches(
  result: Awaited<ReturnType<Driver['listObjects']>>,
  expected: ListObjectsAssertion['expectation'],
): boolean {
  if (expected === 'error') return !result.ok;
  return result.ok && idSetsEqual(result.value, expected);
}

function expandMatches(
  result: Awaited<ReturnType<Driver['expand']>>,
  expected: ExpandAssertion['expectation'],
  mode: Driver['expandMode'],
): boolean {
  if (expected === 'error') return !result.ok;
  if (!result.ok) return false;
  if (mode !== 'structural') return false; // flattened-mode expand goldens deferred to Phase 5
  return expandTreesEqual(result.value, expected);
}

/** Per-case lifecycle: reset + loadModel once, then additive stages; invoke `onStage` after each. */
async function forEachStage(
  suite: TestSuite,
  drivers: readonly Driver[],
  skipFenced: boolean,
  onStage: (testCase: TestCase, stage: Stage, index: number) => Promise<void>,
): Promise<void> {
  for (const testCase of suite.tests) {
    if (skipFenced && testCase.fenced !== undefined) continue;
    if (testCase.stages.length === 0) continue;
    for (const driver of drivers) await driver.reset();
    // Stages are additive in tuples; the MODEL may also evolve between stages (matrix §8.8). The first
    // stage `loadModel`s (fresh); a later stage whose model differs `swapModel`s (keeps tuples).
    let appliedModel: string | undefined;
    let index = 0;
    for (const stage of testCase.stages) {
      if (!('json' in stage.model)) {
        throw new Error(`case "${testCase.name}": model not lowered to JSON before running`);
      }
      const json = stage.model.json;
      const key = JSON.stringify(json);
      if (appliedModel === undefined) {
        for (const driver of drivers) await driver.loadModel(json);
      } else if (key !== appliedModel) {
        for (const driver of drivers) await driver.swapModel(json);
      }
      appliedModel = key;
      for (const driver of drivers) await driver.writeTuples(stage.tuples);
      await onStage(testCase, stage, index);
      index += 1;
    }
  }
}

const checkTarget = (a: { object: string; relation: string; user: string }): string =>
  `${a.object}#${a.relation}@${a.user}`;

/** Golden mode: a single driver's results vs the IR's baked expectations. Runs all cases. */
export async function runGolden(suite: TestSuite, driver: Driver): Promise<RunReport> {
  const failures: RunFailure[] = [];
  let total = 0;
  await forEachStage(suite, [driver], false, async (testCase, stage, index) => {
    for (const a of stage.checkAssertions ?? []) {
      total += 1;
      const actual = toCheckTriState(await driver.check(a.tuple));
      if (actual !== a.expectation) {
        failures.push({
          case: testCase.name,
          stage: index,
          kind: 'check',
          target: checkTarget(a.tuple),
          detail: `expected ${a.expectation}, got ${actual}`,
        });
      }
    }
    for (const a of stage.listObjectsAssertions ?? []) {
      total += 1;
      if (!listObjectsMatches(await driver.listObjects(a.request), a.expectation)) {
        failures.push({
          case: testCase.name,
          stage: index,
          kind: 'listObjects',
          target: `${a.request.user}|${a.request.type}#${a.request.relation}`,
          detail: 'result ≠ expectation',
        });
      }
    }
    for (const a of stage.expandAssertions ?? []) {
      total += 1;
      if (!expandMatches(await driver.expand(a.request), a.expectation, driver.expandMode)) {
        failures.push({
          case: testCase.name,
          stage: index,
          kind: 'expand',
          target: `${a.request.object}#${a.request.relation}`,
          detail: 'tree ≠ expectation',
        });
      }
    }
  });
  return report(total, failures);
}

/** Differential mode: every driver compared against the canonical (first) driver. Skips fenced. */
export async function runDifferential(
  suite: TestSuite,
  drivers: readonly Driver[],
): Promise<RunReport> {
  const canonical = drivers[0];
  if (canonical === undefined) throw new Error('runDifferential needs ≥1 driver');
  const others = drivers.slice(1);
  const failures: RunFailure[] = [];
  let total = 0;

  await forEachStage(suite, drivers, true, async (testCase, stage, index) => {
    for (const a of stage.checkAssertions ?? []) {
      const base = await canonical.check(a.tuple);
      for (const other of others) {
        total += 1;
        const cmp = compareCheck(base, await other.check(a.tuple));
        if (!cmp.equal) {
          failures.push({
            case: testCase.name,
            stage: index,
            kind: 'check',
            target: checkTarget(a.tuple),
            detail: `${canonical.name} vs ${other.name}: ${cmp.reason}`,
          });
        }
      }
    }
    for (const a of stage.listObjectsAssertions ?? []) {
      const base = await canonical.listObjects(a.request);
      for (const other of others) {
        total += 1;
        const cmp = compareListObjects(base, await other.listObjects(a.request));
        if (!cmp.equal) {
          failures.push({
            case: testCase.name,
            stage: index,
            kind: 'listObjects',
            target: `${a.request.user}|${a.request.type}#${a.request.relation}`,
            detail: `${canonical.name} vs ${other.name}: ${cmp.reason}`,
          });
        }
      }
    }
    for (const a of stage.expandAssertions ?? []) {
      const base = await canonical.expand(a.request);
      for (const other of others) {
        // Expand-tree shape is a documented by-design divergence (matrix §5): structural-tree compare
        // is only among structural-mode engines (ours / reference / openfga). A `flattened`-mode driver
        // (SpiceDB) is corroborated on check + listObjects, not on expand-tree shape.
        if (other.expandMode !== 'structural') continue;
        total += 1;
        const cmp = compareExpand(
          base,
          await other.expand(a.request),
          canonical.expandMode,
          other.expandMode,
        );
        if (!cmp.equal) {
          failures.push({
            case: testCase.name,
            stage: index,
            kind: 'expand',
            target: `${a.request.object}#${a.request.relation}`,
            detail: `${canonical.name} vs ${other.name}: ${cmp.reason}`,
          });
        }
      }
    }
  });
  return report(total, failures);
}
