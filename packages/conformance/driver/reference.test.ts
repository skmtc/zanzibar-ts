import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { Driver } from '#driver/types.ts';
import type { ExpandTree, TestCase } from '#ir/types.ts';
import { ReferenceDriver } from '#driver/reference.ts';
import { runCoreContract, runExpandStructuralContract } from '#driver/contract.ts';
import { commonCoreFixtures } from '#fixtures/common-core.ts';
import { expandTreesEqual } from '#normalize/expand.ts';

// The reference passes the core contract AND (sharing our recursive expand convention) the structural-expand one.
runCoreContract('reference', () => new ReferenceDriver());
runExpandStructuralContract('reference', () => new ReferenceDriver());

async function load(driver: Driver, testCase: TestCase): Promise<void> {
  const first = testCase.stages[0];
  if (first === undefined || !('json' in first.model)) {
    throw new Error(`fixture ${testCase.name} must have a json model`);
  }
  await driver.loadModel(first.model.json);
  for (const stage of testCase.stages) await driver.writeTuples(stage.tuples);
}

// Each C1–C8 fixture targets one construct; this validates the reference against the hand-known truth
// (and exercises every rewrite op: this/computed/union/intersection/exclusion).
for (const { tag, case: testCase } of commonCoreFixtures) {
  test(`reference matches hand-known expectations for ${tag}`, async () => {
    const d = new ReferenceDriver();
    await load(d, testCase);
    for (const stage of testCase.stages) {
      for (const a of stage.checkAssertions ?? []) {
        const r = await d.check(a.tuple);
        assert(r.ok, `${tag}: unexpected error`);
        assertEquals(
          r.value,
          a.expectation === 'true',
          `${tag}: check(${a.tuple.object}#${a.tuple.relation}@${a.tuple.user}) expected ${a.expectation}`,
        );
      }
    }
  });
}

test('reference listObjects finds all granting objects (C6)', async () => {
  const c6 = commonCoreFixtures.find((f) => f.tag === 'C6');
  assert(c6 !== undefined);
  const d = new ReferenceDriver();
  await load(d, c6.case);
  const anne = await d.listObjects({ user: 'user:anne', type: 'document', relation: 'viewer' });
  const bob = await d.listObjects({ user: 'user:bob', type: 'document', relation: 'viewer' });
  assert(anne.ok && bob.ok);
  assertEquals(anne.value, ['document:1']); // direct
  assertEquals(bob.value, ['document:1']); // via editor (union)
});

test('reference expand is the shallow tree (C6 viewer)', async () => {
  const c6 = commonCoreFixtures.find((f) => f.tag === 'C6');
  assert(c6 !== undefined);
  const d = new ReferenceDriver();
  await load(d, c6.case);
  // viewer = [user] or editor → shallow: direct users leaf + a computed pointer (NOT expanded).
  const r = await d.expand({ object: 'document:1', relation: 'viewer' });
  assert(r.ok);
  const expected: ExpandTree = {
    kind: 'union',
    children: [
      { kind: 'leaf-users', users: ['user:anne'] },
      { kind: 'leaf-computed', userset: 'document:1#editor' },
    ],
  };
  assert(expandTreesEqual(r.value, expected));
});
