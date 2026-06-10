// §9.4 — listObjects completeness via indirect grants (docs/08 §5.3, blind spot B2). ours, the reference,
// AND the Datalog oracle all derive the listObjects CANDIDATE set the same way: "objects of the type that
// appear in the OBJECT position of some tuple" (`objectsOfType`). A differential among them therefore cannot
// catch a candidate that the heuristic MISSES — a blind spot replicated in all three.
//
// This builds a GENUINELY INDEPENDENT oracle: a candidate UNIVERSE = every `type:id` of the queried type
// mentioned ANYWHERE in the tuples (object OR subject position, incl. userset/arrow parents), filtered by
// `check`. If the universe ever finds an object ours.listObjects missed, the object-position derivation is
// incomplete (an information-disclosure-shaped gap if it OVER-lists, a broken-result gap if it UNDER-lists).
// Offline.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type { OpenFgaJsonModel, Tuple } from '@zanzibar-ts/conformance/ir/types';
import { sortUnique } from '@zanzibar-ts/conformance/normalize/order';
import { OursDriver } from '#driver/ours.ts';

// Documents inherit viewer from a parent folder (arrow) and from groups (userset) — so a document can be a
// viewer with NO direct viewer tuple of its own, exercising indirect reachability.
const MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: { relations: { member: { directly_related_user_types: [{ type: 'user' }] } } },
    },
    {
      type: 'folder',
      relations: { viewer: { this: {} } },
      metadata: {
        relations: {
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        editor: { this: {} },
        viewer: {
          union: {
            child: [
              { this: {} },
              { computedUserset: { relation: 'editor' } },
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
          editor: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
          viewer: {
            directly_related_user_types: [
              { type: 'user' },
              { type: 'group', relation: 'member' },
              {
                type: 'user',
                wildcard: {},
              },
            ],
          },
        },
      },
    },
  ],
};

const FOLDERS = ['folder:f0', 'folder:f1'] as const;
const DOCS = ['document:d0', 'document:d1', 'document:d2'] as const;
const GROUPS = ['group:g0', 'group:g1'] as const;
const USERS = ['user:u0', 'user:u1'] as const;

/** Every `type:id` of `type` mentioned ANYWHERE in the tuples — a candidate source independent of the
 * engine's object-position `objectsOfType` heuristic. Wildcards (`type:*`) are not concrete objects. */
function universe(tuples: readonly Tuple[], type: string): readonly string[] {
  const out = new Set<string>();
  for (const t of tuples) {
    for (const ref of [t.object, t.user]) {
      const base = ref.includes('#') ? ref.slice(0, ref.indexOf('#')) : ref;
      const colon = base.indexOf(':');
      if (colon <= 0) continue;
      if (base.slice(0, colon) === type && base.slice(colon + 1) !== '*') out.add(base);
    }
  }
  return [...out];
}

const arbTuple: fc.Arbitrary<Tuple> = fc.oneof(
  fc
    .record({ d: fc.constantFrom(...DOCS), f: fc.constantFrom(...FOLDERS) })
    .map(({ d, f }): Tuple => ({ object: d, relation: 'parent', user: f })),
  fc
    .record({
      d: fc.constantFrom(...DOCS),
      rel: fc.constantFrom('editor', 'viewer'),
      u: fc.constantFrom<string>(...USERS, 'group:g0#member', 'user:*'),
    })
    .map(({ d, rel, u }): Tuple => ({ object: d, relation: rel, user: u })),
  fc
    .record({
      f: fc.constantFrom(...FOLDERS),
      u: fc.constantFrom<string>(...USERS, 'group:g1#member'),
    })
    .map(({ f, u }): Tuple => ({ object: f, relation: 'viewer', user: u })),
  fc
    .record({ g: fc.constantFrom(...GROUPS), u: fc.constantFrom(...USERS) })
    .map(({ g, u }): Tuple => ({ object: g, relation: 'member', user: u })),
);

test('§9.4 ours.listObjects == universe-filtered-by-check (document & folder viewer)', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(arbTuple, { maxLength: 16 }),
      fc.constantFrom<string>(...USERS),
      async (tuples, subject) => {
        const ours = new OursDriver();
        await ours.loadModel(MODEL);
        await ours.writeTuples(tuples);

        for (const type of ['document', 'folder']) {
          const got = await ours.listObjects({ user: subject, type, relation: 'viewer' });
          assert(got.ok, `listObjects errored: ${JSON.stringify(got)}`);

          // Independent oracle: every candidate of `type` mentioned anywhere, filtered by check.
          const expected: string[] = [];
          for (const candidate of universe(tuples, type)) {
            const c = await ours.check({ object: candidate, relation: 'viewer', user: subject });
            assert(c.ok);
            if (c.value) expected.push(candidate);
          }
          assertEquals(
            [...got.value],
            sortUnique(expected),
            `listObjects(${type}#viewer@${subject}) ≠ universe-filtered; tuples=${JSON.stringify(
              tuples,
            )}`,
          );
        }
      },
    ),
    { numRuns: 400 },
  );
});

test('§9.4 anchor: a document that is a viewer ONLY via its parent IS listed (indirect grant)', async () => {
  const ours = new OursDriver();
  await ours.loadModel(MODEL);
  await ours.writeTuples([
    { object: 'document:d0', relation: 'parent', user: 'folder:f0' }, // d0 has NO direct viewer tuple
    { object: 'folder:f0', relation: 'viewer', user: 'user:u0' }, // …but inherits via the folder
  ]);
  const r = await ours.listObjects({ user: 'user:u0', type: 'document', relation: 'viewer' });
  assert(r.ok && r.value.includes('document:d0'), 'd0 is a viewer via parent → must be listed');
});

test('§9.4 anchor: an object with no tuples is never a candidate (sound exclusion)', async () => {
  const ours = new OursDriver();
  await ours.loadModel(MODEL);
  await ours.writeTuples([{ object: 'document:d0', relation: 'editor', user: 'user:u0' }]);
  const r = await ours.listObjects({ user: 'user:u0', type: 'document', relation: 'viewer' });
  assert(r.ok);
  assertEquals([...r.value], ['document:d0']); // only d0; d1/d2 (no tuples) correctly absent
});
