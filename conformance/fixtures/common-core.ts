// C1–C8 common-core fixtures as JSON-model IR cases (matrix §2, CHECKLIST §0.5).
//
// These hand-authored OpenFGA JSON models are the canonical target the DSL→JSON lowering must
// reproduce (verified in Phase 1). The check expectations are hand-known for these tiny models and
// double as golden seeds — Phase 1 verifies them against live OpenFGA before they're baked.

import type { ConstructTag, TestCase } from '#ir/types.ts';
import type {
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '#ir/openfga-model.ts';

const THIS: OpenFgaUserset = { this: {} };
const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });
const userType: OpenFgaTypeDefinition = { type: 'user' };

/** A type whose relations are all directly-assignable `this` over the given references. */
function directType(
  type: string,
  relations: Readonly<Record<string, readonly OpenFgaRelationReference[]>>,
): OpenFgaTypeDefinition {
  const rels: Record<string, OpenFgaUserset> = {};
  const meta: Record<string, { directly_related_user_types: readonly OpenFgaRelationReference[] }> =
    {};
  for (const [name, refs] of Object.entries(relations)) {
    rels[name] = THIS;
    meta[name] = { directly_related_user_types: refs };
  }
  return { type, relations: rels, metadata: { relations: meta } };
}

// C1 — type definition only.
const c1: TestCase = {
  name: 'c1-type-definition',
  scope: ['C1'],
  stages: [
    {
      model: {
        json: { schema_version: '1.1', type_definitions: [userType, { type: 'document' }] },
      },
      tuples: [],
    },
  ],
};

// C2 — direct relation, single type.
const c2: TestCase = {
  name: 'c2-direct-single-type',
  scope: ['C2'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [userType, directType('document', { viewer: [{ type: 'user' }] })],
        },
      },
      tuples: [{ object: 'document:1', relation: 'viewer', user: 'user:anne' }],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:2', relation: 'viewer', user: 'user:anne' },
          expectation: 'false',
        },
      ],
    },
  ],
};

// C3 — direct relation, multiple types.
const c3: TestCase = {
  name: 'c3-direct-multi-type',
  scope: ['C3'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [
            userType,
            { type: 'service' },
            directType('document', { viewer: [{ type: 'user' }, { type: 'service' }] }),
          ],
        },
      },
      tuples: [{ object: 'document:1', relation: 'viewer', user: 'service:bot' }],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'service:bot' },
          expectation: 'true',
        },
      ],
    },
  ],
};

// C4 — userset subject (subject-relation).
const c4: TestCase = {
  name: 'c4-userset-subject',
  scope: ['C4'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [
            userType,
            directType('group', { member: [{ type: 'user' }] }),
            directType('document', { viewer: [{ type: 'group', relation: 'member' }] }),
          ],
        },
      },
      tuples: [
        { object: 'group:eng', relation: 'member', user: 'user:anne' },
        { object: 'document:1', relation: 'viewer', user: 'group:eng#member' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
          expectation: 'true',
        },
      ],
    },
  ],
};

// C5 — computed userset (alias): purely-computed relation, no directly_related_user_types.
const c5: TestCase = {
  name: 'c5-computed-userset',
  scope: ['C5'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [
            userType,
            {
              type: 'document',
              relations: { viewer: THIS, can_read: computed('viewer') },
              metadata: {
                relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } },
              },
            },
          ],
        },
      },
      tuples: [{ object: 'document:1', relation: 'viewer', user: 'user:anne' }],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'can_read', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
          expectation: 'true',
        },
      ],
    },
  ],
};

// C6 — union (blended: direct [user] OR computed editor).
const c6: TestCase = {
  name: 'c6-union',
  scope: ['C6'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [
            userType,
            {
              type: 'document',
              relations: { editor: THIS, viewer: { union: { child: [THIS, computed('editor')] } } },
              metadata: {
                relations: {
                  editor: { directly_related_user_types: [{ type: 'user' }] },
                  viewer: { directly_related_user_types: [{ type: 'user' }] },
                },
              },
            },
          ],
        },
      },
      tuples: [
        { object: 'document:1', relation: 'editor', user: 'user:bob' },
        { object: 'document:1', relation: 'viewer', user: 'user:anne' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:bob' },
          expectation: 'true',
        },
      ],
    },
  ],
};

// C7 — intersection (purely computed).
const c7: TestCase = {
  name: 'c7-intersection',
  scope: ['C7'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [
            userType,
            {
              type: 'document',
              relations: {
                editor: THIS,
                active: THIS,
                can_edit: { intersection: { child: [computed('editor'), computed('active')] } },
              },
              metadata: {
                relations: {
                  editor: { directly_related_user_types: [{ type: 'user' }] },
                  active: { directly_related_user_types: [{ type: 'user' }] },
                },
              },
            },
          ],
        },
      },
      tuples: [
        { object: 'document:1', relation: 'editor', user: 'user:anne' },
        { object: 'document:1', relation: 'active', user: 'user:anne' },
        { object: 'document:1', relation: 'editor', user: 'user:bob' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'can_edit', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'can_edit', user: 'user:bob' },
          expectation: 'false',
        },
      ],
    },
  ],
};

// C8 — exclusion (purely computed).
const c8: TestCase = {
  name: 'c8-exclusion',
  scope: ['C8'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [
            userType,
            {
              type: 'document',
              relations: {
                editor: THIS,
                banned: THIS,
                can_edit: {
                  difference: { base: computed('editor'), subtract: computed('banned') },
                },
              },
              metadata: {
                relations: {
                  editor: { directly_related_user_types: [{ type: 'user' }] },
                  banned: { directly_related_user_types: [{ type: 'user' }] },
                },
              },
            },
          ],
        },
      },
      tuples: [
        { object: 'document:1', relation: 'editor', user: 'user:anne' },
        { object: 'document:1', relation: 'editor', user: 'user:bob' },
        { object: 'document:1', relation: 'banned', user: 'user:bob' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'can_edit', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'can_edit', user: 'user:bob' },
          expectation: 'false',
        },
      ],
    },
  ],
};

export const commonCoreFixtures: readonly {
  readonly tag: ConstructTag;
  readonly case: TestCase;
}[] = [
  { tag: 'C1', case: c1 },
  { tag: 'C2', case: c2 },
  { tag: 'C3', case: c3 },
  { tag: 'C4', case: c4 },
  { tag: 'C5', case: c5 },
  { tag: 'C6', case: c6 },
  { tag: 'C7', case: c7 },
  { tag: 'C8', case: c8 },
];
