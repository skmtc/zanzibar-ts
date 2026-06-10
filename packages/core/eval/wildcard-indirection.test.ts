// §9.5 — wildcard over-grant via userset / arrow (docs/08 §5.5, §1 security asymmetry). A typed public
// wildcard (`user:*`) is the broadest grant in the model; a bug that lets it match the WRONG subject type,
// or over-propagate through a userset / arrow, is an OVER-GRANT (the security-critical direction). Two
// subject types (`user`, `employee`) make the type-discrimination guard sharp: `user:*` must grant every
// user and NO employee, even when inherited through `group#member` and `viewer from parent`. Offline
// three-way [reference, ours, datalog] + targeted anchors; a live five-way lane validates against OpenFGA
// (+ SpiceDB) — no exclusion, so wildcard×exclusion stays out of scope (matrix §5).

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

const userTypes = [
  { type: 'user' },
  { type: 'user', wildcard: {} },
  {
    type: 'group',
    relation: 'member',
  },
] as const;

const MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    { type: 'employee' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: { relations: { member: { directly_related_user_types: [...userTypes] } } },
    },
    {
      type: 'folder',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [...userTypes] } } },
    },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        viewer: {
          union: {
            child: [
              { this: {} },
              {
                tupleToUserset: {
                  tupleset: { relation: 'parent' },
                  computedUserset: { relation: 'viewer' },
                },
              },
            ],
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'folder' }] },
          viewer: { directly_related_user_types: [...userTypes] },
        },
      },
    },
  ],
};

const GROUPS = ['group:g0', 'group:g1'] as const;
const FOLDERS = ['folder:f0'] as const;
const DOCS = ['document:d0', 'document:d1'] as const;
// Writable subjects are only the type-valid ones (the model allows user / user:* / group#member, NOT
// employee — OpenFGA rejects an invalid write). `employee` appears only as a QUERY subject below.
const SUBJECTS = ['user:u0', 'user:u1', 'user:*', 'group:g0#member'] as const;
// Queries deliberately include an EMPLOYEE — `user:*` must never grant it (the over-grant guard).
const QUERY_SUBJECTS = ['user:u0', 'user:u1', 'employee:e0'] as const;

const ours = new OursDriver();

function suiteOf(name: string, tuples: readonly Tuple[]): TestSuite {
  const objects = [...GROUPS, ...FOLDERS, ...DOCS];
  const checkAssertions: CheckAssertion[] = objects.flatMap((o) =>
    QUERY_SUBJECTS.map((u): CheckAssertion => {
      const relation = o.startsWith('group:') ? 'member' : 'viewer';
      return { tuple: { object: o, relation, user: u }, expectation: 'false' };
    }),
  );
  const listObjectsAssertions: ListObjectsAssertion[] = QUERY_SUBJECTS.flatMap((u) =>
    ['document', 'folder', 'group'].map(
      (type): ListObjectsAssertion => ({
        request: { user: u, type, relation: type === 'group' ? 'member' : 'viewer' },
        expectation: [],
      }),
    ),
  );
  const stage: Stage = { model: { json: MODEL }, tuples, checkAssertions, listObjectsAssertions };
  return { tests: [{ name, stages: [stage] }] };
}

const arbTuple: fc.Arbitrary<Tuple> = fc.oneof(
  fc
    .record({ g: fc.constantFrom(...GROUPS), u: fc.constantFrom(...SUBJECTS) })
    .map(({ g, u }): Tuple => ({ object: g, relation: 'member', user: u })),
  fc
    .record({ f: fc.constantFrom(...FOLDERS), u: fc.constantFrom(...SUBJECTS) })
    .map(({ f, u }): Tuple => ({ object: f, relation: 'viewer', user: u })),
  fc
    .record({ d: fc.constantFrom(...DOCS), u: fc.constantFrom(...SUBJECTS) })
    .map(({ d, u }): Tuple => ({ object: d, relation: 'viewer', user: u })),
  fc
    .record({ d: fc.constantFrom(...DOCS), f: fc.constantFrom(...FOLDERS) })
    .map(({ d, f }): Tuple => ({ object: d, relation: 'parent', user: f })),
);

const offline = [new ReferenceDriver(), new OursDriver(), new DatalogDriver()] as const;

test('§9.5 over-grant anchor: user:* grants every USER but NO employee — through userset AND arrow', async () => {
  await ours.loadModel(MODEL);
  await ours.writeTuples([
    { object: 'group:g0', relation: 'member', user: 'user:*' }, // g0 = all users
    { object: 'folder:f0', relation: 'viewer', user: 'group:g0#member' }, // f0 viewer = g0 members
    { object: 'document:d0', relation: 'parent', user: 'folder:f0' }, // d0 inherits f0's viewers
  ]);
  // user:anne → member(g0) via wildcard → viewer(f0) via userset → viewer(d0) via arrow. THREE hops.
  const u = await ours.check({ object: 'document:d0', relation: 'viewer', user: 'user:anne' });
  assert(u.ok && u.value === true, 'a user must inherit viewer through wildcard→userset→arrow');
  // employee:e0 must NOT — `user:*` is typed; granting it would be an over-grant.
  const e = await ours.check({ object: 'document:d0', relation: 'viewer', user: 'employee:e0' });
  assert(e.ok && e.value === false, 'OVER-GRANT GUARD: user:* must not grant an employee');
  // direct membership still type-checks: an employee is not in a user:* group.
  const em = await ours.check({ object: 'group:g0', relation: 'member', user: 'employee:e0' });
  assert(em.ok && em.value === false, 'OVER-GRANT GUARD: employee not a member of a user:* group');
});

test('§9.5 ours == datalog == reference: wildcards through userset/arrow (random)', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(arbTuple, { maxLength: 14 }), async (tuples) => {
      const report = await runDifferential(suiteOf('wildcard-fuzz', tuples), [...offline]);
      assert(
        report.failures.length === 0,
        `DIVERGENCE:\n${JSON.stringify({ tuples, failures: report.failures }, null, 2)}`,
      );
    }),
    { numRuns: 400 },
  );
});

if (oraclesEnabled()) {
  // SpiceDB is EXCLUDED (matrix §5): it rejects this model at schema-write — "wildcard relations cannot be
  // transitively included" (a `user:*` wildcard reaching `viewer` through `group#member`). OpenFGA accepts
  // it, so a four-way validates the wildcard-through-indirection semantics against the canonical engine.
  const live: readonly Driver[] = [
    new ReferenceDriver(),
    new OpenFgaDriver(),
    new OursDriver(),
    new DatalogDriver(),
  ];
  // OpenFGA rejects an "implicit" self-tuple at write (`group:g0#member@group:g0#member`); harmless to the
  // offline engines, filtered for the live leg (same as §9.3).
  const isImplicit = (t: Tuple): boolean => t.user === `${t.object}#${t.relation}`;
  test('§9.5 LIVE four-way: wildcards through userset/arrow vs OpenFGA', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbTuple, { maxLength: 14 }), async (raw) => {
        const tuples = raw.filter((t) => !isImplicit(t));
        const report = await runDifferential(suiteOf('wildcard-live', tuples), [...live]);
        assert(
          report.failures.length === 0,
          `DIVERGENCE:\n${JSON.stringify({ tuples, failures: report.failures }, null, 2)}`,
        );
      }),
      { numRuns: Number(process.env.FUZZ_RUNS ?? '120') },
    );
  });
}
