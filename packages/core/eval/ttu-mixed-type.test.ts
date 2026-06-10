// §9.18 regression — two TTU (arrow) bugs the corpus-completeness audit surfaced once TTU cases were
// admitted to the imported corpus (they had been excluded by a stale C1–C8 scope filter, so the arrow's
// mixed-type / model-evolution behaviour went untested). BOTH lived in all three top-down resolvers (ours +
// the reference; datalog had only #2) and are FIXED in lockstep:
//
//   BUG #1 — arrow to a type that lacks the computed relation. A tupleset typed `[folder, team]` may reach a
//   `team` parent, but `team` has no `viewer`. OpenFGA treats that path as contributing NOTHING (falsy); ours
//   + the reference instead THREW `relation_not_found`. (corpus: relations_not_defined_in_some_child_type_falsy)
//
//   BUG #2 — arrow tupleset read ignored the tupleset relation's CURRENT type restrictions. A parent tuple
//   pointing to a type the tupleset no longer allows (narrowed by model evolution, or simply never allowed)
//   was still followed → OVER-GRANT. The fix applies the §8.8 read-time filter to the tupleset read, exactly
//   as `this` resolution already did. (corpus: ttu_multiple_parents stage 1 — parent narrowed group1,group2 → group1)
//
// Hand-derived anchors pin the canonical truth via ours (agreement alone wouldn't have caught #1 — both
// top-down engines threw together); an offline three-way + a live four-way vs OpenFGA cover the breadth.

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type {
  CheckAssertion,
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
import { buildModel } from '#model/build.ts';
import { MemoryStore } from '#store/memory.ts';
import { createEngine } from '#engine.ts';
import { OursDriver } from '#driver/ours.ts';

// `team` has NO relations → an arrow reaching a team parent finds no `viewer` (bug #1). `parent` allows
// `[folder, team]`; `viewerParent` allows ONLY `[group1]` so a `group2` parent is orphaned (bug #2). Both
// groups define `member`, so bug #2's path is falsy ONLY because of the type-restriction filter — not the
// missing-relation guard — which isolates it from bug #1.
const MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    { type: 'team' },
    {
      type: 'group1',
      relations: { member: { this: {} } },
      metadata: { relations: { member: { directly_related_user_types: [{ type: 'user' }] } } },
    },
    {
      type: 'group2',
      relations: { member: { this: {} } },
      metadata: { relations: { member: { directly_related_user_types: [{ type: 'user' }] } } },
    },
    {
      type: 'folder',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        viewerParent: { this: {} },
        viewer: {
          tupleToUserset: {
            tupleset: { relation: 'parent' },
            computedUserset: { relation: 'viewer' },
          },
        },
        gated: {
          tupleToUserset: {
            tupleset: { relation: 'viewerParent' },
            computedUserset: { relation: 'member' },
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'folder' }, { type: 'team' }] },
          viewerParent: { directly_related_user_types: [{ type: 'group1' }] },
          viewer: { directly_related_user_types: [] },
          gated: { directly_related_user_types: [] },
        },
      },
    },
  ],
};

const built = buildModel(MODEL);
if (!built.ok) throw new Error(built.error.message);
const MODEL_IR = built.value;

test('§9.18 BUG #1: an arrow to a type lacking the computed relation is FALSY, not an error', async () => {
  const engine = createEngine(MODEL_IR, { store: new MemoryStore() });
  await engine.write([
    { object: 'folder:f', relation: 'viewer', subject: 'user:a' },
    { object: 'document:d', relation: 'parent', subject: 'folder:f' }, // a folder parent (has viewer)
    { object: 'document:d', relation: 'parent', subject: 'team:t' }, // a team parent (NO viewer)
  ]);
  // The team:t parent must not throw — the folder path grants, the team path contributes nothing.
  const granted = await engine.check({
    object: 'document:d',
    relation: 'viewer',
    subject: 'user:a',
  });
  assert(granted.ok && granted.value === true, 'folder path grants; team path must not error');
  // A non-member: the team:t parent must yield FALSE, never surface as an error outcome.
  const denied = await engine.check({
    object: 'document:d',
    relation: 'viewer',
    subject: 'user:b',
  });
  assert(
    denied.ok,
    `arrow to a relation-less type must be falsy, got error: ${JSON.stringify(denied)}`,
  );
  assert(denied.value === false, 'non-member is not a viewer');
});

test('§9.18 BUG #2: a tupleset parent the relation no longer allows is IGNORED (no over-grant)', async () => {
  const engine = createEngine(MODEL_IR, { store: new MemoryStore() });
  await engine.write([
    { object: 'group1:g1', relation: 'member', subject: 'user:a' },
    { object: 'group2:g2', relation: 'member', subject: 'user:a' },
    { object: 'document:d', relation: 'viewerParent', subject: 'group1:g1' }, // allowed (group1)
    { object: 'document:d', relation: 'viewerParent', subject: 'group2:g2' }, // ORPHANED (group2 not allowed)
  ]);
  // Via the allowed group1 parent → granted.
  const viaAllowed = await engine.check({
    object: 'document:d',
    relation: 'gated',
    subject: 'user:a',
  });
  assert(viaAllowed.ok && viaAllowed.value === true, 'the allowed group1 parent grants');
  // user:b is a member of NEITHER allowed parent; the group2 parent is orphaned → must be false (was an over-grant).
  await engine.write([{ object: 'group2:g2', relation: 'member', subject: 'user:b' }]);
  const viaOrphan = await engine.check({
    object: 'document:d',
    relation: 'gated',
    subject: 'user:b',
  });
  assert(
    viaOrphan.ok && viaOrphan.value === false,
    'OVER-GRANT GUARD: an orphaned tupleset parent must be ignored',
  );
});

// --- offline three-way + live four-way over random tuple streams ---------------------------------

const FOLDERS = ['folder:f0', 'folder:f1'] as const;
const TEAMS = ['team:t0'] as const;
const GROUPS = ['group1:g0', 'group2:g0'] as const; // group2 is orphaned for viewerParent
const DOCS = ['document:d0', 'document:d1'] as const;
const USERS = ['user:a', 'user:b'] as const;

const arbTuple: fc.Arbitrary<Tuple> = fc.oneof(
  fc.record({ f: fc.constantFrom(...FOLDERS), u: fc.constantFrom(...USERS) }).map(
    ({ f, u }): Tuple => ({
      object: f,
      relation: 'viewer',
      user: u,
    }),
  ),
  fc.record({ g: fc.constantFrom(...GROUPS), u: fc.constantFrom(...USERS) }).map(
    ({ g, u }): Tuple => ({
      object: g,
      relation: 'member',
      user: u,
    }),
  ),
  fc
    .record({ d: fc.constantFrom(...DOCS), p: fc.constantFrom(...FOLDERS, ...TEAMS) })
    .map(({ d, p }): Tuple => ({ object: d, relation: 'parent', user: p })),
  fc.record({ d: fc.constantFrom(...DOCS), g: fc.constantFrom(...GROUPS) }).map(
    ({ d, g }): Tuple => ({
      object: d,
      relation: 'viewerParent',
      user: g,
    }),
  ),
);

function suiteOf(name: string, tuples: readonly Tuple[]): TestSuite {
  const checkAssertions: CheckAssertion[] = DOCS.flatMap((o) =>
    USERS.flatMap((u) =>
      (['viewer', 'gated'] as const).map(
        (relation): CheckAssertion => ({
          tuple: { object: o, relation, user: u },
          expectation: 'false', // golden mode is off here; runDifferential ignores expectation
        }),
      ),
    ),
  );
  const stage: Stage = {
    model: { json: MODEL },
    tuples,
    checkAssertions,
    listObjectsAssertions: [],
  };
  return { tests: [{ name, stages: [stage] }] };
}

test('§9.18 ours == reference == datalog: mixed-type + orphaned arrows (random)', async () => {
  const offline = [new ReferenceDriver(), new OursDriver(), new DatalogDriver()];
  await fc.assert(
    fc.asyncProperty(fc.array(arbTuple, { maxLength: 12 }), async (tuples) => {
      const report = await runDifferential(suiteOf('ttu-mixed', tuples), offline);
      assert(
        report.failures.length === 0,
        `DIVERGENCE:\n${JSON.stringify({ tuples, failures: report.failures }, null, 2)}`,
      );
    }),
    { numRuns: 300 },
  );
});

if (oraclesEnabled()) {
  // BUG #2's anchor is an ORPHANED write (`viewerParent@group2`, group2 ∉ the relation's `[group1]`) — but
  // OpenFGA VALIDATES writes and rejects it, so it can never hold the orphaned tuple (it just answers false).
  // Bug #2's canonical confirmation therefore comes from the imported corpus (`ttu_multiple_parents`, model
  // evolution — OpenFGA stores valid then narrows); this live leg filters that one type-invalid write and so
  // validates BUG #1 (the mixed-type arrow reaching a relation-less `team` parent) against OpenFGA directly.
  const liveWritable = (t: Tuple): boolean =>
    !(t.relation === 'viewerParent' && t.user.startsWith('group2:'));
  test('§9.18 LIVE four-way: mixed-type arrow (relation absent on a parent type) vs OpenFGA', async () => {
    const live: readonly Driver[] = [
      new ReferenceDriver(),
      new OpenFgaDriver(),
      new OursDriver(),
      new DatalogDriver(),
    ];
    await fc.assert(
      fc.asyncProperty(fc.array(arbTuple, { maxLength: 12 }), async (raw) => {
        const tuples = raw.filter(liveWritable);
        const report = await runDifferential(suiteOf('ttu-mixed-live', tuples), [...live]);
        assert(
          report.failures.length === 0,
          `DIVERGENCE:\n${JSON.stringify({ tuples, failures: report.failures }, null, 2)}`,
        );
      }),
      { numRuns: Number(process.env.FUZZ_RUNS ?? '120') },
    );
  });
}
