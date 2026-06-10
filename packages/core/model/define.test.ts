// §16.2 — the typed builder is equivalent to authoring OpenFGA JSON by hand. For each construct the model
// authored via `defineModel((t) => …)` must lower to the SAME validated `Model` IR as `buildModel(json)` over
// the hand-written equivalent JSON (so every existing correctness property transfers for free). Plus: a
// behavioral check through the engine, and the definition-time throw contract on an invalid model.

import { describe, test } from 'vitest';
import { assert, assertEquals, assertThrows } from '@zanzibar-ts/testkit';
import { buildModel } from '#model/build.ts';
import type { Model } from '#model/types.ts';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { createEngine } from '#engine.ts';
import { condition, defineModel, ModelDefinitionError } from '#model/define.ts';

/** Build a reference IR from hand-written JSON, asserting it is valid. */
function ir(json: OpenFgaJsonModel): Model {
  const built = buildModel(json);
  assert(built.ok, `fixture JSON should build: ${built.ok ? '' : built.error.message}`);
  return built.value;
}

const userType = { type: 'user' };

// Each case: the same model authored two ways. The builder IR must deep-equal the hand-JSON IR.
const cases: readonly { name: string; built: Model; json: OpenFgaJsonModel }[] = [
  {
    name: 'C1 — type definitions only',
    built: defineModel((t) => ({ user: t.type(), document: t.type() })),
    json: { schema_version: '1.1', type_definitions: [userType, { type: 'document' }] },
  },
  {
    name: 'C2 — direct single type',
    built: defineModel((t) => ({ user: t.type(), document: t.type({ viewer: t.assign('user') }) })),
    json: {
      schema_version: '1.1',
      type_definitions: [
        userType,
        {
          type: 'document',
          relations: { viewer: { this: {} } },
          metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
        },
      ],
    },
  },
  {
    name: 'C4 — userset (nested group) + multi-type assign',
    built: defineModel((t) => ({
      user: t.type(),
      group: t.type({ member: t.assign('user', 'group#member') }),
    })),
    json: {
      schema_version: '1.1',
      type_definitions: [
        userType,
        {
          type: 'group',
          relations: { member: { this: {} } },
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
    },
  },
  {
    name: 'computed — t.from reuses another relation',
    built: defineModel((t) => ({
      user: t.type(),
      document: t.type({ editor: t.assign('user'), viewer: t.from('editor') }),
    })),
    json: {
      schema_version: '1.1',
      type_definitions: [
        userType,
        {
          type: 'document',
          relations: { editor: { this: {} }, viewer: { computedUserset: { relation: 'editor' } } },
          metadata: {
            relations: {
              editor: { directly_related_user_types: [{ type: 'user' }] },
              viewer: { directly_related_user_types: [] },
            },
          },
        },
      ],
    },
  },
  {
    name: 'union with this + computed (t.or over assign/from)',
    built: defineModel((t) => ({
      user: t.type(),
      document: t.type({
        editor: t.assign('user'),
        viewer: t.or(t.assign('user'), t.from('editor')),
      }),
    })),
    json: {
      schema_version: '1.1',
      type_definitions: [
        userType,
        {
          type: 'document',
          relations: {
            editor: { this: {} },
            viewer: {
              union: { child: [{ this: {} }, { computedUserset: { relation: 'editor' } }] },
            },
          },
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
  {
    name: 'C9 — arrow (tuple-to-userset) in a union',
    built: defineModel((t) => ({
      user: t.type(),
      folder: t.type({ viewer: t.assign('user') }),
      document: t.type({
        parent: t.assign('folder'),
        viewer: t.or(t.assign('user'), t.arrow('parent', 'viewer')),
      }),
    })),
    json: {
      schema_version: '1.1',
      type_definitions: [
        userType,
        {
          type: 'folder',
          relations: { viewer: { this: {} } },
          metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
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
              viewer: { directly_related_user_types: [{ type: 'user' }] },
            },
          },
        },
      ],
    },
  },
  {
    name: 'intersection + exclusion (t.and / t.butNot)',
    built: defineModel((t) => ({
      user: t.type(),
      document: t.type({
        editor: t.assign('user'),
        banned: t.assign('user'),
        approver: t.assign('user'),
        viewer: t.and(t.from('editor'), t.butNot(t.from('approver'), t.from('banned'))),
      }),
    })),
    json: {
      schema_version: '1.1',
      type_definitions: [
        userType,
        {
          type: 'document',
          relations: {
            editor: { this: {} },
            banned: { this: {} },
            approver: { this: {} },
            viewer: {
              intersection: {
                child: [
                  { computedUserset: { relation: 'editor' } },
                  {
                    difference: {
                      base: { computedUserset: { relation: 'approver' } },
                      subtract: { computedUserset: { relation: 'banned' } },
                    },
                  },
                ],
              },
            },
          },
          metadata: {
            relations: {
              editor: { directly_related_user_types: [{ type: 'user' }] },
              banned: { directly_related_user_types: [{ type: 'user' }] },
              approver: { directly_related_user_types: [{ type: 'user' }] },
              viewer: { directly_related_user_types: [] },
            },
          },
        },
      ],
    },
  },
  {
    name: 'wildcard — [user:*]',
    built: defineModel((t) => ({
      user: t.type(),
      document: t.type({ viewer: t.assign('user:*') }),
    })),
    json: {
      schema_version: '1.1',
      type_definitions: [
        userType,
        {
          type: 'document',
          relations: { viewer: { this: {} } },
          metadata: {
            relations: {
              viewer: { directly_related_user_types: [{ type: 'user', wildcard: {} }] },
            },
          },
        },
      ],
    },
  },
  {
    name: 'conditions — [user with unexpired] (§15)',
    built: defineModel(
      (t) => ({
        user: t.type(),
        document: t.type({ viewer: t.assign(t.with('user', 'unexpired')) }),
      }),
      {
        conditions: {
          unexpired: condition('now < expiry', { now: 'timestamp', expiry: 'timestamp' }),
        },
      },
    ),
    json: {
      schema_version: '1.1',
      type_definitions: [
        userType,
        {
          type: 'document',
          relations: { viewer: { this: {} } },
          metadata: {
            relations: {
              viewer: {
                directly_related_user_types: [{ type: 'user', condition: 'unexpired' }],
              },
            },
          },
        },
      ],
      conditions: {
        unexpired: {
          name: 'unexpired',
          expression: 'now < expiry',
          parameters: {
            now: { type_name: 'TYPE_NAME_TIMESTAMP' },
            expiry: { type_name: 'TYPE_NAME_TIMESTAMP' },
          },
        },
      },
    },
  },
];

describe('§16.2 builder ≡ buildModel(equivalent JSON)', () => {
  for (const c of cases) {
    // Compare the IR fields (`types`/`conditions`); the builder result also carries an inert `__typed` brand
    // (§16.3) that the hand-built reference lacks, so compare the model proper, not the wrapper object.
    test(c.name, () =>
      assertEquals({ types: c.built.types, conditions: c.built.conditions }, ir(c.json)),
    );
  }
});

test('§16.2 authored model works through the engine (behavioral)', async () => {
  const authz = defineModel((tk) => ({
    user: tk.type(),
    group: tk.type({ member: tk.assign('user', 'group#member') }),
    document: tk.type({
      editor: tk.assign('user'),
      viewer: tk.or(tk.assign('user', 'group#member'), tk.from('editor')),
    }),
  }));

  const engine = createEngine(authz);
  await engine.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
    { object: 'document:readme', relation: 'editor', subject: 'user:bob' },
  ]);

  assertEquals(
    await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
    { ok: true, value: true },
  );
  assertEquals(
    await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:bob' }),
    { ok: true, value: true }, // bob is an editor ⇒ a viewer
  );
  assertEquals(
    await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:carol' }),
    { ok: true, value: false },
  );
});

describe('§16.2 invalid model throws ModelDefinitionError at definition', () => {
  test('dangling computed userset → relation_not_found', () => {
    const e = assertThrows(
      () =>
        defineModel((tk) => ({ user: tk.type(), document: tk.type({ viewer: tk.from('ghost') }) })),
      ModelDefinitionError,
    );
    assertEquals(e.category, 'relation_not_found');
  });

  test('dangling type restriction → type_not_found', () => {
    const e = assertThrows(
      () => defineModel((tk) => ({ document: tk.type({ viewer: tk.assign('ghost') }) })),
      ModelDefinitionError,
    );
    assertEquals(e.category, 'type_not_found');
  });

  test('condition over an undeclared parameter → validation', () => {
    const e = assertThrows(
      () =>
        defineModel(
          (tk) => ({
            user: tk.type(),
            document: tk.type({ viewer: tk.assign(tk.with('user', 'c')) }),
          }),
          { conditions: { c: { expression: 'a < b', parameters: { a: 'int' } } } },
        ),
      ModelDefinitionError,
    );
    assertEquals(e.category, 'validation');
  });

  test('restriction referencing an undeclared condition → validation', () => {
    const e = assertThrows(
      () =>
        defineModel((tk) => ({
          user: tk.type(),
          document: tk.type({ viewer: tk.assign(tk.with('user', 'missing')) }),
        })),
      ModelDefinitionError,
    );
    assertEquals(e.category, 'validation');
  });

  test('malformed assignable reference → validation', () => {
    assertThrows(
      () => defineModel((tk) => ({ document: tk.type({ viewer: tk.assign('user:bob') }) })),
      ModelDefinitionError,
    );
  });
});
