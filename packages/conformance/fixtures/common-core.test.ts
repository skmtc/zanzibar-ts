import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import { validateSuite } from '#ir/validate.ts';
import { commonCoreFixtures } from '#fixtures/common-core.ts';

test('fixtures cover C1 through C8 in order', () => {
  assertEquals(
    commonCoreFixtures.map((f) => f.tag),
    ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'],
  );
});

test('all C1–C8 fixtures validate structurally as one suite', () => {
  const result = validateSuite({ tests: commonCoreFixtures.map((f) => f.case) });
  assertEquals(result, { ok: true });
});

for (const { tag, case: testCase } of commonCoreFixtures) {
  test(`fixture ${tag} (${testCase.name}) validates`, () => {
    const result = validateSuite({ tests: [testCase] });
    assert(result.ok, result.ok ? '' : JSON.stringify(result.errors));
  });
}
