import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type {
  CheckRequest,
  Driver,
  EngineResult,
  ExpandMode,
  ExpandRequest,
  ListObjectsRequest,
} from '#driver/types.ts';
import type { ExpandTree, TestCase, TestSuite } from '#ir/types.ts';
import { ReferenceDriver } from '#driver/reference.ts';
import { commonCoreFixtures } from '#fixtures/common-core.ts';
import { runDifferential, runGolden } from '#run/runner.ts';

const fixtureSuite: TestSuite = { tests: commonCoreFixtures.map((f) => f.case) };

// A deliberately-wrong driver: every check is `true`. Forces differential disagreement.
class AlwaysAllowDriver implements Driver {
  readonly name = 'always-allow';
  readonly expandMode: ExpandMode = 'structural';
  loadModel(): Promise<void> {
    return Promise.resolve();
  }
  swapModel(): Promise<void> {
    return Promise.resolve();
  }
  writeTuples(): Promise<void> {
    return Promise.resolve();
  }
  check(_request: CheckRequest): Promise<EngineResult<boolean>> {
    return Promise.resolve({ ok: true, value: true });
  }
  expand(_request: ExpandRequest): Promise<EngineResult<ExpandTree>> {
    return Promise.resolve({ ok: true, value: { kind: 'leaf-users', users: [] } });
  }
  listObjects(_request: ListObjectsRequest): Promise<EngineResult<readonly string[]>> {
    return Promise.resolve({ ok: true, value: [] });
  }
  reset(): Promise<void> {
    return Promise.resolve();
  }
}

test('golden: reference passes the full C1–C8 fixture corpus', async () => {
  const result = await runGolden(fixtureSuite, new ReferenceDriver());
  assertEquals(result.failures, []);
  assert(result.total >= 12); // C2..C8 check assertions
  assertEquals(result.passed, result.total);
});

test('golden: a planted wrong expectation fails red', async () => {
  const c2 = commonCoreFixtures.find((f) => f.tag === 'C2');
  assert(c2 !== undefined);
  // Flip the first check expectation from true → false.
  const broken: TestCase = {
    name: 'c2-broken',
    stages: [
      {
        model: c2.case.stages[0]!.model,
        tuples: c2.case.stages[0]!.tuples,
        checkAssertions: [
          {
            tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
            expectation: 'false',
          },
        ],
      },
    ],
  };
  const result = await runGolden({ tests: [broken] }, new ReferenceDriver());
  assertEquals(result.failures.length, 1);
  assertEquals(result.failures[0]?.detail, 'expected false, got true');
});

test('differential: a driver agrees with itself (no failures)', async () => {
  const result = await runDifferential(fixtureSuite, [
    new ReferenceDriver(),
    new ReferenceDriver(),
  ]);
  assertEquals(result.failures, []);
  assert(result.total >= 12);
});

test('differential: a divergent driver is caught', async () => {
  const result = await runDifferential(fixtureSuite, [
    new ReferenceDriver(),
    new AlwaysAllowDriver(),
  ]);
  assert(result.failures.length > 0); // e.g. C2 document:2 viewer = false vs true
});

test('differential: fenced cases are skipped from cross-compare', async () => {
  const c2 = commonCoreFixtures.find((f) => f.tag === 'C2');
  assert(c2 !== undefined);
  const fenced: TestCase = { ...c2.case, name: 'c2-fenced', fenced: 'cycle' };
  // reference vs always-allow would disagree, but the case is fenced → skipped → no failures.
  const result = await runDifferential({ tests: [fenced] }, [
    new ReferenceDriver(),
    new AlwaysAllowDriver(),
  ]);
  assertEquals(result.total, 0);
  assertEquals(result.failures, []);
});
