// Edge / adversarial stream (CHECKLIST §2.4) — pure C1–C8 resolution edges the happy-path corpus
// doesn't reach. Hand-authored expectations, verified against the reference (offline golden) AND live
// OpenFGA (differential). Boundary edges that test fenced behaviour (depth/cycle/wildcard×exclusion)
// are out of this common-core stream.

import type {
  OpenFgaJsonModel,
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '#ir/openfga-model.ts';
import type { TestCase } from '#ir/types.ts';

const THIS: OpenFgaUserset = { this: {} };
const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });
const userRef: OpenFgaRelationReference = { type: 'user' };

function documentModel(
  relations: Readonly<Record<string, OpenFgaUserset>>,
  assignable: Readonly<Record<string, readonly OpenFgaRelationReference[]>>,
  extra: readonly OpenFgaTypeDefinition[] = [],
): { readonly json: OpenFgaJsonModel } {
  const meta: Record<string, { directly_related_user_types: readonly OpenFgaRelationReference[] }> =
    {};
  for (const [name, refs] of Object.entries(assignable)) {
    meta[name] = { directly_related_user_types: refs };
  }
  return {
    json: {
      schema_version: '1.1',
      type_definitions: [
        { type: 'user' },
        ...extra,
        { type: 'document', relations, metadata: { relations: meta } },
      ],
    },
  };
}

// 1 — diamond: `both = a ∩ b`, with a and b both computed from the same `base` (shared sub-node).
const diamond: TestCase = {
  name: 'edge-diamond-computed',
  scope: ['C5', 'C7'],
  stages: [
    {
      model: documentModel(
        {
          base: THIS,
          a: computed('base'),
          b: computed('base'),
          both: { intersection: { child: [computed('a'), computed('b')] } },
        },
        { base: [userRef] },
      ),
      tuples: [{ object: 'document:1', relation: 'base', user: 'user:anne' }],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'both', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'both', user: 'user:bob' },
          expectation: 'false',
        },
      ],
    },
  ],
};

// 2 — intersection with one empty branch ⇒ false.
const intersectionEmpty: TestCase = {
  name: 'edge-intersection-empty-branch',
  scope: ['C7'],
  stages: [
    {
      model: documentModel(
        { x: THIS, y: THIS, both: { intersection: { child: [computed('x'), computed('y')] } } },
        { x: [userRef], y: [userRef] },
      ),
      tuples: [{ object: 'document:1', relation: 'x', user: 'user:anne' }],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'both', user: 'user:anne' },
          expectation: 'false',
        },
        { tuple: { object: 'document:1', relation: 'x', user: 'user:anne' }, expectation: 'true' },
      ],
    },
  ],
};

// 3 — exclusion: subtract empty ⇒ base; subtract present ⇒ false.
const exclusion: TestCase = {
  name: 'edge-exclusion-subtract',
  scope: ['C8'],
  stages: [
    {
      model: documentModel(
        {
          base: THIS,
          banned: THIS,
          allowed: { difference: { base: computed('base'), subtract: computed('banned') } },
        },
        { base: [userRef], banned: [userRef] },
      ),
      tuples: [
        { object: 'document:1', relation: 'base', user: 'user:anne' },
        { object: 'document:1', relation: 'base', user: 'user:bob' },
        { object: 'document:1', relation: 'banned', user: 'user:bob' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'allowed', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'allowed', user: 'user:bob' },
          expectation: 'false',
        },
      ],
    },
  ],
};

// 4 — computed alias chain 3 deep.
const chain: TestCase = {
  name: 'edge-computed-chain',
  scope: ['C5'],
  stages: [
    {
      model: documentModel(
        { base: THIS, a: computed('base'), b: computed('a'), c: computed('b') },
        { base: [userRef] },
      ),
      tuples: [{ object: 'document:1', relation: 'base', user: 'user:anne' }],
      checkAssertions: [
        { tuple: { object: 'document:1', relation: 'c', user: 'user:anne' }, expectation: 'true' },
        { tuple: { object: 'document:1', relation: 'c', user: 'user:bob' }, expectation: 'false' },
      ],
    },
  ],
};

// 5 — subject reachable ONLY via a userset member, never assigned directly (C4 resolution).
const group: OpenFgaTypeDefinition = {
  type: 'group',
  relations: { member: THIS },
  metadata: { relations: { member: { directly_related_user_types: [userRef] } } },
};
const usersetOnly: TestCase = {
  name: 'edge-userset-member-only',
  scope: ['C4'],
  stages: [
    {
      model: documentModel({ viewer: THIS }, { viewer: [{ type: 'group', relation: 'member' }] }, [
        group,
      ]),
      tuples: [
        { object: 'group:eng', relation: 'member', user: 'user:anne' },
        { object: 'document:1', relation: 'viewer', user: 'group:eng#member' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:bob' },
          expectation: 'false',
        },
      ],
    },
  ],
};

// 6 — identifiers are case-sensitive.
const caseSensitive: TestCase = {
  name: 'edge-case-sensitivity',
  scope: ['C2'],
  stages: [
    {
      model: documentModel({ viewer: THIS }, { viewer: [userRef] }),
      tuples: [{ object: 'document:1', relation: 'viewer', user: 'user:Anne' }],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:Anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
          expectation: 'false',
        },
      ],
    },
  ],
};

// 7 — listObjects over multiple objects (sorted set).
const listObjectsMulti: TestCase = {
  name: 'edge-list-objects-multi',
  scope: ['C2'],
  stages: [
    {
      model: documentModel({ viewer: THIS }, { viewer: [userRef] }),
      tuples: [
        { object: 'document:3', relation: 'viewer', user: 'user:anne' },
        { object: 'document:1', relation: 'viewer', user: 'user:anne' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:2', relation: 'viewer', user: 'user:anne' },
          expectation: 'false',
        },
      ],
      listObjectsAssertions: [
        {
          request: { user: 'user:anne', type: 'document', relation: 'viewer' },
          expectation: ['document:1', 'document:3'],
        },
      ],
    },
  ],
};

export const edgeCases: readonly TestCase[] = [
  diamond,
  intersectionEmpty,
  exclusion,
  chain,
  usersetOnly,
  caseSensitive,
  listObjectsMulti,
];
