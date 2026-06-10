// Curated stream (CHECKLIST §2.2) — realistic C1–C8 scenarios that double as documentation. Each is
// verified against the reference (offline golden) AND live OpenFGA (differential). Folder/parent
// hierarchies (TTU, C9+) are out of scope, so role cascades are modelled via union+computed.

import type {
  OpenFgaJsonModel,
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '#ir/openfga-model.ts';
import type { TestCase } from '#ir/types.ts';

const THIS: OpenFgaUserset = { this: {} };
const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });
const orSelf = (relation: string): OpenFgaUserset => ({
  union: { child: [THIS, computed(relation)] },
});
const user: OpenFgaRelationReference = { type: 'user' };

function typeDef(
  type: string,
  relations: Readonly<Record<string, OpenFgaUserset>>,
  assignable: Readonly<Record<string, readonly OpenFgaRelationReference[]>>,
): OpenFgaTypeDefinition {
  const meta: Record<string, { directly_related_user_types: readonly OpenFgaRelationReference[] }> =
    {};
  for (const [name, refs] of Object.entries(assignable)) {
    meta[name] = { directly_related_user_types: refs };
  }
  return { type, relations, metadata: { relations: meta } };
}

const model = (...defs: OpenFgaTypeDefinition[]): { readonly json: OpenFgaJsonModel } => ({
  json: { schema_version: '1.1', type_definitions: [{ type: 'user' }, ...defs] },
});

// 1 — Google-Docs-style sharing: owner ⊆ editor ⊆ viewer (cascade via union+computed).
const googleDocs: TestCase = {
  name: 'curated-google-docs-sharing',
  scope: ['C2', 'C5', 'C6'],
  stages: [
    {
      model: model(
        typeDef(
          'document',
          { owner: THIS, editor: orSelf('owner'), viewer: orSelf('editor') },
          { owner: [user], editor: [user], viewer: [user] },
        ),
      ),
      tuples: [
        { object: 'document:1', relation: 'owner', user: 'user:anne' },
        { object: 'document:1', relation: 'editor', user: 'user:bob' },
        { object: 'document:1', relation: 'viewer', user: 'user:carol' },
        { object: 'document:2', relation: 'owner', user: 'user:anne' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
          expectation: 'true',
        }, // owner→viewer
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:bob' },
          expectation: 'true',
        }, // editor→viewer
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:carol' },
          expectation: 'true',
        }, // direct
        {
          tuple: { object: 'document:1', relation: 'editor', user: 'user:carol' },
          expectation: 'false',
        }, // viewer ⊄ editor
        {
          tuple: { object: 'document:1', relation: 'owner', user: 'user:bob' },
          expectation: 'false',
        },
      ],
      listObjectsAssertions: [
        {
          request: { user: 'user:anne', type: 'document', relation: 'viewer' },
          expectation: ['document:1', 'document:2'],
        },
      ],
      expandAssertions: [
        {
          request: { object: 'document:1', relation: 'viewer' },
          expectation: {
            kind: 'union',
            children: [
              { kind: 'leaf-users', users: ['user:carol'] },
              { kind: 'leaf-computed', userset: 'document:1#editor' },
            ],
          },
        },
      ],
    },
  ],
};

// 2 — GitHub repo roles: admin ⊆ maintain ⊆ write ⊆ triage ⊆ read.
const githubRoles: TestCase = {
  name: 'curated-github-repo-roles',
  scope: ['C2', 'C5', 'C6'],
  stages: [
    {
      model: model(
        typeDef(
          'repo',
          {
            admin: THIS,
            maintain: orSelf('admin'),
            write: orSelf('maintain'),
            triage: orSelf('write'),
            read: orSelf('triage'),
          },
          { admin: [user], maintain: [user], write: [user], triage: [user], read: [user] },
        ),
      ),
      tuples: [
        { object: 'repo:1', relation: 'admin', user: 'user:anne' },
        { object: 'repo:1', relation: 'write', user: 'user:bob' },
      ],
      checkAssertions: [
        { tuple: { object: 'repo:1', relation: 'read', user: 'user:anne' }, expectation: 'true' }, // admin→read
        { tuple: { object: 'repo:1', relation: 'read', user: 'user:bob' }, expectation: 'true' }, // write→read
        { tuple: { object: 'repo:1', relation: 'triage', user: 'user:bob' }, expectation: 'true' },
        {
          tuple: { object: 'repo:1', relation: 'maintain', user: 'user:bob' },
          expectation: 'false',
        }, // write ⊄ maintain
        { tuple: { object: 'repo:1', relation: 'admin', user: 'user:bob' }, expectation: 'false' },
      ],
      listObjectsAssertions: [
        { request: { user: 'user:bob', type: 'repo', relation: 'read' }, expectation: ['repo:1'] },
      ],
    },
  ],
};

// 3 — Multi-tenant isolation via org membership (C4 userset subject).
const multiTenant: TestCase = {
  name: 'curated-multi-tenant-isolation',
  scope: ['C2', 'C4'],
  stages: [
    {
      model: model(
        typeDef('org', { member: THIS }, { member: [user] }),
        typeDef('document', { viewer: THIS }, { viewer: [{ type: 'org', relation: 'member' }] }),
      ),
      tuples: [
        { object: 'org:acme', relation: 'member', user: 'user:anne' },
        { object: 'org:globex', relation: 'member', user: 'user:bob' },
        { object: 'document:1', relation: 'viewer', user: 'org:acme#member' },
        { object: 'document:2', relation: 'viewer', user: 'org:globex#member' },
      ],
      checkAssertions: [
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
          expectation: 'true',
        },
        {
          tuple: { object: 'document:1', relation: 'viewer', user: 'user:bob' },
          expectation: 'false',
        }, // isolation
        {
          tuple: { object: 'document:2', relation: 'viewer', user: 'user:bob' },
          expectation: 'true',
        },
      ],
      listObjectsAssertions: [
        {
          request: { user: 'user:anne', type: 'document', relation: 'viewer' },
          expectation: ['document:1'],
        },
      ],
      expandAssertions: [
        {
          request: { object: 'document:1', relation: 'viewer' },
          expectation: { kind: 'leaf-users', users: ['org:acme#member'] },
        },
      ],
    },
  ],
};

// 4 — active editors except banned (intersection + exclusion).
const activeEditors: TestCase = {
  name: 'curated-active-editors-except-banned',
  scope: ['C7', 'C8'],
  stages: [
    {
      model: model(
        typeDef(
          'document',
          {
            editor: THIS,
            active: THIS,
            banned: THIS,
            can_edit: {
              difference: {
                base: { intersection: { child: [computed('editor'), computed('active')] } },
                subtract: computed('banned'),
              },
            },
          },
          { editor: [user], active: [user], banned: [user] },
        ),
      ),
      tuples: [
        { object: 'document:1', relation: 'editor', user: 'user:anne' },
        { object: 'document:1', relation: 'active', user: 'user:anne' },
        { object: 'document:1', relation: 'editor', user: 'user:bob' },
        { object: 'document:1', relation: 'active', user: 'user:bob' },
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
        }, // banned
        {
          tuple: { object: 'document:1', relation: 'can_edit', user: 'user:carol' },
          expectation: 'false',
        }, // not editor
      ],
      listObjectsAssertions: [
        {
          request: { user: 'user:anne', type: 'document', relation: 'can_edit' },
          expectation: ['document:1'],
        },
      ],
    },
  ],
};

export const curatedScenarios: readonly TestCase[] = [
  googleDocs,
  githubRoles,
  multiTenant,
  activeEditors,
];
