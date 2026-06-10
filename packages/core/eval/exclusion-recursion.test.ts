// §9.3 — exclusion under recursion (docs/08 §5.2, blind spot B1). The subtlest interaction in the engine:
// a `difference` (negation) whose operands are themselves RECURSIVE. ours evaluates both sides top-down with
// the cycle fence; the Datalog oracle evaluates them BOTTOM-UP with STRATIFIED negation (the subtract side
// forced into a strictly-lower stratum, fully materialized before the difference is taken). These two
// strategies are the most likely to disagree on negation-over-recursion, and the models are fenced from
// OpenFGA/SpiceDB (recursive schemas), so ours / reference / datalog are the only judges (B1).
//
// The model is FIXED and STRATIFIABLE (viewer = editor − banned, both grantable via recursive groups; no
// negation cycle), so Datalog never errors and is a sound oracle; only the tuple graph varies. Offline.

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
import { OpenFgaDriver } from '@zanzibar-ts/conformance/driver/openfga';
import { oraclesEnabled } from '@zanzibar-ts/conformance/run/oracles-enabled';
import type { Driver } from '@zanzibar-ts/conformance/driver/types';
import { OursDriver } from '#driver/ours.ts';

const MODEL: OpenFgaJsonModel = {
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
    {
      type: 'document',
      relations: {
        editor: { this: {} },
        banned: { this: {} },
        // viewer = editor AND NOT banned — both operands resolve through recursive groups.
        viewer: {
          difference: {
            base: { computedUserset: { relation: 'editor' } },
            subtract: { computedUserset: { relation: 'banned' } },
          },
        },
      },
      metadata: {
        relations: {
          editor: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
          banned: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const GROUPS = ['group:g0', 'group:g1', 'group:g2'] as const;
const DOCS = ['document:d0', 'document:d1'] as const;
const USERS = ['user:u0', 'user:u1'] as const;
const GROUPSETS = GROUPS.map((g) => `${g}#member`);
const RELATIONS = ['viewer', 'editor', 'banned'] as const;

function suiteOf(name: string, tuples: readonly Tuple[]): TestSuite {
  const checkAssertions: CheckAssertion[] = DOCS.flatMap((d) =>
    RELATIONS.flatMap((rel) =>
      USERS.map(
        (u): CheckAssertion => ({
          tuple: { object: d, relation: rel, user: u },
          expectation: 'false',
        }),
      ),
    ),
  );
  const listObjectsAssertions: ListObjectsAssertion[] = USERS.map(
    (u): ListObjectsAssertion => ({
      request: { user: u, type: 'document', relation: 'viewer' },
      expectation: [],
    }),
  );
  const stage: Stage = { model: { json: MODEL }, tuples, checkAssertions, listObjectsAssertions };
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

test('§9.3 anchor: negation FIRES through a group cycle (editor via group, banned direct → not viewer)', async () => {
  const ours = new OursDriver();
  await ours.loadModel(MODEL);
  await ours.writeTuples([
    { object: 'group:g0', relation: 'member', user: 'group:g1#member' },
    { object: 'group:g1', relation: 'member', user: 'group:g0#member' }, // group cycle
    { object: 'group:g0', relation: 'member', user: 'user:u0' },
    { object: 'document:d0', relation: 'editor', user: 'group:g1#member' }, // u0 is editor via the cycle
    { object: 'document:d0', relation: 'banned', user: 'user:u0' }, // …but banned directly
  ]);
  const editor = await ours.check({ object: 'document:d0', relation: 'editor', user: 'user:u0' });
  const viewer = await ours.check({ object: 'document:d0', relation: 'viewer', user: 'user:u0' });
  assert(editor.ok && editor.value === true, 'u0 must be editor (via the group cycle)');
  assert(viewer.ok && viewer.value === false, 'u0 is banned → NOT viewer (negation must fire)');
  // and a non-banned editor IS a viewer (negation does not over-fire)
  await ours.writeTuples([{ object: 'document:d0', relation: 'editor', user: 'user:u1' }]);
  const v1 = await ours.check({ object: 'document:d0', relation: 'viewer', user: 'user:u1' });
  assert(v1.ok && v1.value === true, 'u1 is editor and not banned → viewer');
});

// editor / banned grants land on a user OR a (recursive) group#member; group edges build the recursion.
const arbTuple: fc.Arbitrary<Tuple> = fc.oneof(
  fc
    .record({ from: fc.constantFrom(...GROUPS), to: fc.constantFrom(...GROUPS) })
    .map(({ from, to }): Tuple => ({ object: from, relation: 'member', user: `${to}#member` })),
  fc
    .record({ group: fc.constantFrom(...GROUPS), user: fc.constantFrom(...USERS) })
    .map(({ group, user }): Tuple => ({ object: group, relation: 'member', user })),
  fc
    .record({
      doc: fc.constantFrom(...DOCS),
      rel: fc.constantFrom('editor', 'banned'),
      subj: fc.constantFrom(...USERS, ...GROUPSETS),
    })
    .map(({ doc, rel, subj }): Tuple => ({ object: doc, relation: rel, user: subj })),
);

test('§9.3 ours == datalog == reference: negation over recursive editor/banned (random graphs)', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(arbTuple, { minLength: 1, maxLength: 14 }), async (tuples) => {
      await expectAgreement('exclusion-recursion-fuzz', tuples);
    }),
    { numRuns: 400 },
  );
});

// LIVE four-way against the CANONICAL engine (§9.3a validation). Recursive schemas are fenced from the
// five-way, so this is the only place ours+reference are checked against OpenFGA on negation-over-recursion
// — proving the §9.3a fix matches the canonical engine, not just the (also-fixed) bottom-up Datalog oracle.
// SpiceDB is excluded: its LookupResources errors on cyclic membership data (a §5 divergence, see §8.2).
if (oraclesEnabled()) {
  const liveDrivers: readonly Driver[] = [
    new ReferenceDriver(),
    new OpenFgaDriver(),
    new OursDriver(),
    new DatalogDriver(),
  ];
  // OpenFGA rejects an "implicit" userset tuple at write time — one whose subject userset names the SAME
  // object#relation as the tuple itself (e.g. `group:g0#member@group:g0#member`). The offline engines accept
  // it as a harmless self-loop (and agree), so it stays in the offline lanes; the live lane filters it.
  const isImplicit = (t: Tuple): boolean => t.user === `${t.object}#${t.relation}`;

  test('§9.3 LIVE four-way [reference, openfga, ours, datalog]: negation over recursion', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbTuple, { minLength: 1, maxLength: 14 }), async (raw) => {
        const tuples = raw.filter((t) => !isImplicit(t));
        const report = await runDifferential(suiteOf('exclusion-recursion-live', tuples), [
          ...liveDrivers,
        ]);
        assert(
          report.failures.length === 0,
          `DIVERGENCE:\n${JSON.stringify({ tuples, failures: report.failures }, null, 2)}`,
        );
      }),
      { numRuns: Number(process.env.FUZZ_RUNS ?? '150') },
    );
  });
}
