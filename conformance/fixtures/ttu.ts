// C9–C11 fixtures (Phase 4) — the tuple-to-userset arrow + nesting (matrix §2, C9/C10/C11). These
// hand-authored OpenFGA JSON models + hand-known expectations are the second-pass corpus, the target
// the DSL→JSON lowering reproduces and the live OpenFGA oracle confirms (differential). C9/C10 use the
// classic `document → folder` parent hierarchy; C11 is pure nesting (no TTU).

import type { ConstructTag, TestCase } from '#ir/types.ts';
import type {
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '#ir/openfga-model.ts';

const THIS: OpenFgaUserset = { this: {} };
const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });
const arrow = (tupleset: string, computedRelation: string): OpenFgaUserset => ({
  tupleToUserset: {
    tupleset: { relation: tupleset },
    computedUserset: { relation: computedRelation },
  },
});
const userType: OpenFgaTypeDefinition = { type: 'user' };

/** A type whose listed relations are all directly-assignable `this` over the given references. */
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

const folderViewer = directType('folder', { viewer: [{ type: 'user' }] });

// C9 — the arrow: `define viewer: viewer from parent`.
const c9: TestCase = {
  name: 'c9-ttu-arrow',
  scope: ['C9'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [
            userType,
            folderViewer,
            {
              type: 'document',
              relations: { parent: THIS, viewer: arrow('parent', 'viewer') },
              metadata: {
                relations: { parent: { directly_related_user_types: [{ type: 'folder' }] } },
              },
            },
          ],
        },
      },
      tuples: [
        { object: 'folder:f1', relation: 'viewer', user: 'user:anne' },
        { object: 'document:d1', relation: 'parent', user: 'folder:f1' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:d1', relation: 'viewer', user: 'user:anne' },
          expectation: 'true',
        }, // via parent folder:f1
        {
          tuple: { object: 'document:d1', relation: 'viewer', user: 'user:bob' },
          expectation: 'false',
        }, // not a folder viewer
        {
          tuple: { object: 'document:d2', relation: 'viewer', user: 'user:anne' },
          expectation: 'false',
        }, // no parent tuple
      ],
      listObjectsAssertions: [
        {
          request: { user: 'user:anne', type: 'document', relation: 'viewer' },
          expectation: ['document:d1'],
        },
      ],
    },
  ],
};

// C10 — direct OR arrow: `define viewer: [user] or viewer from parent`.
const c10: TestCase = {
  name: 'c10-ttu-union',
  scope: ['C10'],
  stages: [
    {
      model: {
        json: {
          schema_version: '1.1',
          type_definitions: [
            userType,
            folderViewer,
            {
              type: 'document',
              relations: {
                parent: THIS,
                viewer: { union: { child: [THIS, arrow('parent', 'viewer')] } },
              },
              metadata: {
                relations: {
                  parent: { directly_related_user_types: [{ type: 'folder' }] },
                  viewer: { directly_related_user_types: [{ type: 'user' }] },
                },
              },
            },
          ],
        },
      },
      tuples: [
        { object: 'document:d1', relation: 'viewer', user: 'user:direct' },
        { object: 'document:d1', relation: 'parent', user: 'folder:f1' },
        { object: 'folder:f1', relation: 'viewer', user: 'user:cascade' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:d1', relation: 'viewer', user: 'user:direct' },
          expectation: 'true',
        }, // direct branch
        {
          tuple: { object: 'document:d1', relation: 'viewer', user: 'user:cascade' },
          expectation: 'true',
        }, // TTU branch
        {
          tuple: { object: 'document:d1', relation: 'viewer', user: 'user:nobody' },
          expectation: 'false',
        }, // neither
      ],
      listObjectsAssertions: [
        {
          request: { user: 'user:cascade', type: 'document', relation: 'viewer' },
          expectation: ['document:d1'],
        },
      ],
    },
  ],
};

// C11 — nested set ops `(a or b) and c` (no TTU; precedence).
const c11: TestCase = {
  name: 'c11-nested-set-ops',
  scope: ['C11'],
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
                a: THIS,
                b: THIS,
                c: THIS,
                x: {
                  intersection: {
                    child: [{ union: { child: [computed('a'), computed('b')] } }, computed('c')],
                  },
                },
              },
              metadata: {
                relations: {
                  a: { directly_related_user_types: [{ type: 'user' }] },
                  b: { directly_related_user_types: [{ type: 'user' }] },
                  c: { directly_related_user_types: [{ type: 'user' }] },
                },
              },
            },
          ],
        },
      },
      tuples: [
        { object: 'document:d1', relation: 'a', user: 'user:anne' },
        { object: 'document:d1', relation: 'c', user: 'user:anne' }, // (a or b) and c → true
        { object: 'document:d1', relation: 'b', user: 'user:dave' },
        { object: 'document:d1', relation: 'c', user: 'user:dave' }, // (a or b) and c → true
        { object: 'document:d1', relation: 'a', user: 'user:bob' }, // a but no c → false
        { object: 'document:d1', relation: 'c', user: 'user:carol' }, // c but no a/b → false
      ],
      checkAssertions: [
        { tuple: { object: 'document:d1', relation: 'x', user: 'user:anne' }, expectation: 'true' },
        { tuple: { object: 'document:d1', relation: 'x', user: 'user:dave' }, expectation: 'true' },
        { tuple: { object: 'document:d1', relation: 'x', user: 'user:bob' }, expectation: 'false' },
        {
          tuple: { object: 'document:d1', relation: 'x', user: 'user:carol' },
          expectation: 'false',
        },
      ],
      listObjectsAssertions: [
        {
          request: { user: 'user:anne', type: 'document', relation: 'x' },
          expectation: ['document:d1'],
        },
        {
          request: { user: 'user:bob', type: 'document', relation: 'x' },
          expectation: [],
        },
      ],
    },
  ],
};

export const ttuFixtures: readonly {
  readonly tag: ConstructTag;
  readonly case: TestCase;
}[] = [
  { tag: 'C9', case: c9 },
  { tag: 'C10', case: c10 },
  { tag: 'C11', case: c11 },
];
