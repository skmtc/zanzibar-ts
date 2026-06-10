// §9.2 — memo / cycle-poisoning hunt (docs/08 §5.1, blind spot B1). ours resolves top-down with a per-query
// memo and a cycle fence (`pending → false`). Naive top-down memoization with cycle-cut-to-false does NOT in
// general compute the least fixpoint that a BOTTOM-UP evaluator does — a subgoal memoized `false` because a
// cycle was active when it was first reached can poison the rest of the query. The reference shares the SAME
// top-down strategy, so `ours == reference` cannot catch this; the Datalog oracle (bottom-up stratified
// fixpoint) is the discriminator. Recursive schemas are FENCED from OpenFGA/SpiceDB, so these self-authored
// engines are the only judges (B1) — making the paradigm gap between top-down and bottom-up the whole test.
//
// Positive recursion (nested groups) has a unique least fixpoint and stratifies trivially, so Datalog is a
// sound oracle here. Offline; fast lane.

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type {
  CheckAssertion,
  ListObjectsAssertion,
  OpenFgaJsonModel,
  Stage,
  TestSuite,
  Tuple,
} from '@zanzibar-ts/conformance/ir/types';
import { runDifferential } from '@zanzibar-ts/conformance/run/runner';
import { ReferenceDriver } from '@zanzibar-ts/conformance/driver/reference';
import { DatalogDriver } from '@zanzibar-ts/conformance/driver/datalog';
import { OursDriver } from '#driver/ours.ts';

// Nested groups: `member` accepts users AND other groups' members → arbitrary (incl. cyclic) recursion.
const RECURSIVE_MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: {
        relations: {
          member: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const GROUPS = ['group:g0', 'group:g1', 'group:g2', 'group:g3'] as const;
const USERS = ['user:u0', 'user:u1', 'user:u2'] as const;

function suiteOf(name: string, tuples: readonly Tuple[]): TestSuite {
  const checkAssertions: CheckAssertion[] = GROUPS.flatMap((g) =>
    USERS.map(
      (u): CheckAssertion => ({
        tuple: { object: g, relation: 'member', user: u },
        expectation: 'false', // differential compares drivers to each other, not to this placeholder
      }),
    ),
  );
  const listObjectsAssertions: ListObjectsAssertion[] = USERS.map(
    (u): ListObjectsAssertion => ({
      request: { user: u, type: 'group', relation: 'member' },
      expectation: [],
    }),
  );
  const stage: Stage = {
    model: { json: RECURSIVE_MODEL },
    tuples,
    checkAssertions,
    listObjectsAssertions,
  };
  return { tests: [{ name, stages: [stage] }] };
}

const drivers = [new ReferenceDriver(), new OursDriver(), new DatalogDriver()] as const;

async function expectAgreement(name: string, tuples: readonly Tuple[]): Promise<void> {
  const report = await runDifferential(suiteOf(name, tuples), [...drivers]);
  assert(
    report.failures.length === 0,
    `DIVERGENCE on ${name}:\n${JSON.stringify({ tuples, failures: report.failures }, null, 2)}`,
  );
}

test('§9.2 poisoning scenario: a↔b cycle + a direct grant — both groups resolve the member', async () => {
  // a's members include b's members; b's include a's (cycle). a ALSO directly has user:x.
  // Correct least-fixpoint answer: user:x ∈ a#member AND ∈ b#member. A poisoned memo would resolve b false.
  await expectAgreement('poison-2cycle', [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' },
    { object: 'group:g0', relation: 'member', user: 'user:u0' },
  ]);
});

test('§9.2 poisoning scenario: 3-cycle with the grant on the LAST-visited node', async () => {
  await expectAgreement('poison-3cycle', [
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g2#member' },
    { object: 'group:g2', relation: 'member', user: 'group:g0#member' },
    { object: 'group:g2', relation: 'member', user: 'user:u1' },
  ]);
});

// Membership edge: group#member ← group#member (recursion), or group#member ← user (a direct grant).
const arbEdge: fc.Arbitrary<Tuple> = fc.oneof(
  fc
    .record({ from: fc.constantFrom(...GROUPS), to: fc.constantFrom(...GROUPS) })
    .map(({ from, to }): Tuple => ({ object: from, relation: 'member', user: `${to}#member` })),
  fc
    .record({ group: fc.constantFrom(...GROUPS), user: fc.constantFrom(...USERS) })
    .map(({ group, user }): Tuple => ({ object: group, relation: 'member', user })),
);

test('§9.2 meaningfulness anchor: the recursion actually resolves TRUE through the cycles', async () => {
  // Guards against the differential being vacuous (three engines agreeing on all-false). If memoization
  // poisoned a node, one of these would come back false while the others stayed true — caught above; here we
  // pin the ground truth so the agreement is over a NON-trivial recursive result.
  const ours = new OursDriver();
  await ours.loadModel(RECURSIVE_MODEL);
  await ours.writeTuples([
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' }, // a↔b cycle
    { object: 'group:g0', relation: 'member', user: 'user:u0' }, // grant on g0
  ]);
  for (const g of ['group:g0', 'group:g1']) {
    const r = await ours.check({ object: g, relation: 'member', user: 'user:u0' });
    assert(
      r.ok && r.value === true,
      `expected ${g}#member@user:u0 = true (got ${JSON.stringify(r)})`,
    );
  }
  const absent = await ours.check({ object: 'group:g2', relation: 'member', user: 'user:u0' });
  assert(absent.ok && absent.value === false, 'group:g2 has no path to user:u0 — must be false');
});

test('§9.2 ours == datalog == reference over RANDOM nested-group recursion graphs (incl. cycles)', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(arbEdge, { minLength: 1, maxLength: 12 }), async (tuples) => {
      await expectAgreement('recursion-fuzz', tuples);
    }),
    { numRuns: 400 },
  );
});
