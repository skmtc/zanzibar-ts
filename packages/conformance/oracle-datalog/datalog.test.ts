// Per-construct unit tests for the Datalog oracle (CHECKLIST §8.4): validate the encoding of each
// rewrite construct in ISOLATION, against hand-computed expectations, BEFORE the oracle joins the
// differential. Independent of the reference + engine — the expectations are written by hand here, so a
// shared misunderstanding can't leak in. Constructs C1–C8 + the TTU arrow + stratification + errors.

import { test } from 'vitest';
import { assertEquals, assertThrows } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, OpenFgaUserset } from '#ir/openfga-model.ts';
import type { Tuple } from '#ir/types.ts';
import { DatalogEvalError, DatalogProgram } from '#oracle-datalog/program.ts';
import { DatalogDriver } from '#driver/datalog.ts';

// --- tiny model builders ------------------------------------------------------------------------

const userRef = [{ type: 'user' }];

function docModel(
  relations: Record<string, OpenFgaUserset>,
  meta: Record<
    string,
    { directly_related_user_types: readonly { type: string; relation?: string }[] }
  >,
  extraTypes: OpenFgaJsonModel['type_definitions'] = [],
): OpenFgaJsonModel {
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      ...extraTypes,
      { type: 'document', relations, metadata: { relations: meta } },
    ],
  };
}

function prog(model: OpenFgaJsonModel, tuples: readonly Tuple[]): DatalogProgram {
  const p = new DatalogProgram();
  p.loadModel(model);
  p.writeTuples(tuples);
  return p;
}

const THIS: OpenFgaUserset = { this: {} };
const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });

// --- C1: direct -------------------------------------------------------------------------------

test('datalog C1: direct (this)', () => {
  const p = prog(docModel({ viewer: THIS }, { viewer: { directly_related_user_types: userRef } }), [
    { object: 'document:1', relation: 'viewer', user: 'user:a' },
  ]);
  assertEquals(p.check('document:1', 'viewer', 'user:a'), true);
  assertEquals(p.check('document:1', 'viewer', 'user:b'), false);
});

// --- C2: computed userset ---------------------------------------------------------------------

test('datalog C2: computed userset', () => {
  const p = prog(
    docModel(
      { owner: THIS, editor: computed('owner') },
      { owner: { directly_related_user_types: userRef } },
    ),
    [{ object: 'document:1', relation: 'owner', user: 'user:a' }],
  );
  assertEquals(p.check('document:1', 'editor', 'user:a'), true);
  assertEquals(p.check('document:1', 'editor', 'user:b'), false);
});

// --- C3: userset subjects + recursion (nested groups) -----------------------------------------

test('datalog C3: userset subjects resolve transitively (nested groups)', () => {
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'group',
        relations: { member: THIS },
        metadata: {
          relations: {
            member: {
              directly_related_user_types: [
                { type: 'user' },
                {
                  type: 'group',
                  relation: 'member',
                },
              ],
            },
          },
        },
      },
    ],
  };
  const p = prog(model, [
    { object: 'group:g1', relation: 'member', user: 'user:a' },
    { object: 'group:g2', relation: 'member', user: 'group:g1#member' }, // g1's members ⊆ g2
    { object: 'group:g3', relation: 'member', user: 'group:g2#member' }, // and g2's ⊆ g3
  ]);
  assertEquals(p.check('group:g3', 'member', 'user:a'), true); // transitive over 2 hops
  assertEquals(p.check('group:g1', 'member', 'user:a'), true);
  assertEquals(p.check('group:g2', 'member', 'user:b'), false);
});

// --- C5: union --------------------------------------------------------------------------------

test('datalog C5: union', () => {
  const p = prog(
    docModel(
      { editor: THIS, viewer: { union: { child: [THIS, computed('editor')] } } },
      {
        editor: { directly_related_user_types: userRef },
        viewer: { directly_related_user_types: userRef },
      },
    ),
    [
      { object: 'document:1', relation: 'editor', user: 'user:a' },
      { object: 'document:1', relation: 'viewer', user: 'user:b' },
    ],
  );
  assertEquals(p.check('document:1', 'viewer', 'user:a'), true); // via editor branch
  assertEquals(p.check('document:1', 'viewer', 'user:b'), true); // via direct branch
  assertEquals(p.check('document:1', 'viewer', 'user:c'), false);
});

// --- C6: intersection -------------------------------------------------------------------------

test('datalog C6: intersection', () => {
  const p = prog(
    docModel(
      { a: THIS, b: THIS, viewer: { intersection: { child: [computed('a'), computed('b')] } } },
      {
        a: { directly_related_user_types: userRef },
        b: { directly_related_user_types: userRef },
      },
    ),
    [
      { object: 'document:1', relation: 'a', user: 'user:x' },
      { object: 'document:1', relation: 'b', user: 'user:x' },
      { object: 'document:1', relation: 'a', user: 'user:y' },
    ],
  );
  assertEquals(p.check('document:1', 'viewer', 'user:x'), true); // in both
  assertEquals(p.check('document:1', 'viewer', 'user:y'), false); // only in a
});

// --- C7: exclusion (difference) — stratified negation -----------------------------------------

test('datalog C7: exclusion (difference)', () => {
  const p = prog(
    docModel(
      {
        member: THIS,
        banned: THIS,
        viewer: { difference: { base: computed('member'), subtract: computed('banned') } },
      },
      {
        member: { directly_related_user_types: userRef },
        banned: { directly_related_user_types: userRef },
      },
    ),
    [
      { object: 'document:1', relation: 'member', user: 'user:x' },
      { object: 'document:1', relation: 'member', user: 'user:y' },
      { object: 'document:1', relation: 'banned', user: 'user:y' },
    ],
  );
  assertEquals(p.check('document:1', 'viewer', 'user:x'), true); // member, not banned
  assertEquals(p.check('document:1', 'viewer', 'user:y'), false); // member but banned
});

// --- C8: nesting (union of intersection + exclusion) ------------------------------------------

test('datalog C8: nested operators', () => {
  // viewer = (a ∩ b) ∪ (c \ d)
  const p = prog(
    docModel(
      {
        a: THIS,
        b: THIS,
        c: THIS,
        d: THIS,
        viewer: {
          union: {
            child: [
              { intersection: { child: [computed('a'), computed('b')] } },
              { difference: { base: computed('c'), subtract: computed('d') } },
            ],
          },
        },
      },
      {
        a: { directly_related_user_types: userRef },
        b: { directly_related_user_types: userRef },
        c: { directly_related_user_types: userRef },
        d: { directly_related_user_types: userRef },
      },
    ),
    [
      { object: 'document:1', relation: 'a', user: 'user:p' },
      { object: 'document:1', relation: 'b', user: 'user:p' }, // p ∈ a∩b
      { object: 'document:1', relation: 'c', user: 'user:q' }, // q ∈ c, not d
      { object: 'document:1', relation: 'c', user: 'user:r' },
      { object: 'document:1', relation: 'd', user: 'user:r' }, // r ∈ c\d? no — r is in d
    ],
  );
  assertEquals(p.check('document:1', 'viewer', 'user:p'), true); // a∩b branch
  assertEquals(p.check('document:1', 'viewer', 'user:q'), true); // c\d branch
  assertEquals(p.check('document:1', 'viewer', 'user:r'), false); // in c but also d
});

// --- C9–C11: the TTU arrow --------------------------------------------------------------------

test('datalog C9–C11: tupleToUserset arrow (multi-parent)', () => {
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'folder',
        relations: { viewer: THIS },
        metadata: { relations: { viewer: { directly_related_user_types: userRef } } },
      },
      {
        type: 'document',
        relations: {
          parent: THIS,
          viewer: {
            union: {
              child: [
                THIS,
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
            viewer: { directly_related_user_types: userRef },
          },
        },
      },
    ],
  };
  const p = prog(model, [
    { object: 'folder:f0', relation: 'viewer', user: 'user:a' },
    { object: 'folder:f1', relation: 'viewer', user: 'user:b' },
    { object: 'document:1', relation: 'parent', user: 'folder:f0' },
    { object: 'document:1', relation: 'parent', user: 'folder:f1' }, // multi-parent → OR
    { object: 'document:1', relation: 'viewer', user: 'user:c' }, // direct branch
  ]);
  assertEquals(p.check('document:1', 'viewer', 'user:a'), true); // via folder:f0
  assertEquals(p.check('document:1', 'viewer', 'user:b'), true); // via folder:f1
  assertEquals(p.check('document:1', 'viewer', 'user:c'), true); // direct
  assertEquals(p.check('document:1', 'viewer', 'user:d'), false);
});

// --- listObjects ------------------------------------------------------------------------------

test('datalog listObjects: candidate objects where check holds', () => {
  const p = prog(
    docModel(
      {
        member: THIS,
        banned: THIS,
        viewer: { difference: { base: computed('member'), subtract: computed('banned') } },
      },
      {
        member: { directly_related_user_types: userRef },
        banned: { directly_related_user_types: userRef },
      },
    ),
    [
      { object: 'document:1', relation: 'member', user: 'user:x' },
      { object: 'document:2', relation: 'member', user: 'user:x' },
      { object: 'document:2', relation: 'banned', user: 'user:x' }, // x banned on doc 2
      { object: 'document:3', relation: 'member', user: 'user:y' },
    ],
  );
  assertEquals(p.listObjects('document', 'viewer', 'user:x'), ['document:1']);
  assertEquals(p.listObjects('document', 'viewer', 'user:y'), ['document:3']);
});

// --- stratification: recursion feeding a difference (strata 0 → 1) ----------------------------

test('datalog: recursive userset under a difference (stratification)', () => {
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'group',
        relations: { member: THIS },
        metadata: {
          relations: {
            member: {
              directly_related_user_types: [
                { type: 'user' },
                {
                  type: 'group',
                  relation: 'member',
                },
              ],
            },
          },
        },
      },
      {
        type: 'document',
        relations: {
          editor: THIS,
          banned: THIS,
          viewer: { difference: { base: computed('editor'), subtract: computed('banned') } },
        },
        metadata: {
          relations: {
            editor: {
              directly_related_user_types: [
                { type: 'user' },
                {
                  type: 'group',
                  relation: 'member',
                },
              ],
            },
            banned: { directly_related_user_types: userRef },
          },
        },
      },
    ],
  };
  const p = prog(model, [
    { object: 'group:g1', relation: 'member', user: 'user:a' },
    { object: 'group:g2', relation: 'member', user: 'group:g1#member' }, // a ∈ g2 transitively
    { object: 'document:1', relation: 'editor', user: 'group:g2#member' }, // doc editors = {a}
    { object: 'document:1', relation: 'banned', user: 'user:a' },
  ]);
  // editor (stratum 0, recursive) admits a; banned (stratum 0) admits a; viewer (stratum 1) = editor\banned.
  assertEquals(p.check('document:1', 'editor', 'user:a'), true);
  assertEquals(p.check('document:1', 'viewer', 'user:a'), false); // banned wins
});

test('datalog: a negation cycle is unstratifiable → throws', () => {
  const model = docModel(
    {
      a: { difference: { base: { this: {} }, subtract: computed('b') } },
      b: { difference: { base: { this: {} }, subtract: computed('a') } },
    },
    {
      a: { directly_related_user_types: userRef },
      b: { directly_related_user_types: userRef },
    },
  );
  assertThrows(() => new DatalogProgram().loadModel(model), DatalogEvalError, 'stratif');
});

// --- driver-level error mapping ---------------------------------------------------------------

test('datalog driver: undefined relation surfaces as relation_not_found', async () => {
  const d = new DatalogDriver();
  await d.loadModel(
    docModel({ viewer: THIS }, { viewer: { directly_related_user_types: userRef } }),
  );
  const r = await d.check({ object: 'document:1', relation: 'nope', user: 'user:a' });
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.error, 'relation_not_found');
});
