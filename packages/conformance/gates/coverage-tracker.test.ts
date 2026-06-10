import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, TestSuite } from '#ir/types.ts';
import importedJson from '../corpus/imported.json' with { type: 'json' };
import { commonCoreFixtures } from '#fixtures/common-core.ts';
import { ttuFixtures } from '#fixtures/ttu.ts';
import { cellsHitByModel, CoverageTracker } from '#gates/coverage-tracker.ts';

const allFixtures = [...commonCoreFixtures, ...ttuFixtures];

function fixtureModel(tag: string): OpenFgaJsonModel {
  const f = allFixtures.find((x) => x.tag === tag);
  const stage = f?.case.stages[0];
  if (stage === undefined || !('json' in stage.model)) throw new Error(`no json model for ${tag}`);
  return stage.model.json;
}

test('analyzer detects the cell each fixture exercises', () => {
  assert(cellsHitByModel(fixtureModel('C2')).has('C2:direct-single'));
  assert(cellsHitByModel(fixtureModel('C3')).has('C3:direct-multi-type'));
  assert(cellsHitByModel(fixtureModel('C4')).has('C4:userset-subject'));
  assert(cellsHitByModel(fixtureModel('C5')).has('C5:computed-alias'));
  assert(cellsHitByModel(fixtureModel('C6')).has('C6:union-this-computed'));
  assert(cellsHitByModel(fixtureModel('C7')).has('C7:intersection-pair'));
  assert(cellsHitByModel(fixtureModel('C8')).has('C8:exclusion-computed'));
  assert(cellsHitByModel(fixtureModel('C9')).has('C9:ttu-arrow'));
  assert(cellsHitByModel(fixtureModel('C10')).has('C10:ttu-union'));
  assert(cellsHitByModel(fixtureModel('C11')).has('C11:nested-set-ops'));
});

// G1 gate: the corpus must hit every in-scope construct-combination cell — measured, not assumed.
test('G1: fixtures + imported corpus saturate the coverage matrix', () => {
  const tracker = new CoverageTracker();
  for (const { case: testCase } of allFixtures) {
    for (const stage of testCase.stages) {
      if ('json' in stage.model) tracker.record(stage.model.json);
    }
  }
  const imported = importedJson as unknown as TestSuite;
  for (const testCase of imported.tests) {
    for (const stage of testCase.stages) {
      if ('json' in stage.model) tracker.record(stage.model.json);
    }
  }
  assertEquals(tracker.unhit(), [], `unhit G1 cells: ${tracker.unhit().join(', ')}`);
  assert(tracker.saturated());
});
