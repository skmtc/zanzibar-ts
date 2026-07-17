// parseOpenFgaModel (CHECKLIST §12.2): untrusted JSON → typed model, structural shape only. Pins the round-trip
// (a valid model survives parse AND a JSON.stringify→parse cycle unchanged, exercising every userset variant),
// the rejection of each malformed shape, the depth bound (the §9.20a DoS class at parse time), and the split
// from `buildModel` (structurally-valid but semantically-broken parses OK yet fails to build).

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { parseOpenFgaModel } from '#model/parse.ts';
import { buildModel } from '#model/build.ts';

// A model exercising this / computed / TTU / union / intersection / difference + refs with relation+wildcard.
const RICH: OpenFgaJsonModel = {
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
        parent: { this: {} },
        editor: { this: {} },
        banned: { this: {} },
        viewer: {
          union: {
            child: [
              { computedUserset: { relation: 'editor' } },
              {
                tupleToUserset: {
                  tupleset: { relation: 'parent' },
                  computedUserset: { relation: 'viewer' },
                },
              },
              {
                intersection: {
                  child: [{ this: {} }, { computedUserset: { relation: 'editor' } }],
                },
              },
              {
                difference: {
                  base: { this: {} },
                  subtract: { computedUserset: { relation: 'banned' } },
                },
              },
            ],
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'document' }] },
          editor: {
            directly_related_user_types: [{ type: 'user' }, { type: 'user', wildcard: {} }],
          },
          banned: { directly_related_user_types: [{ type: 'user' }] },
          viewer: { directly_related_user_types: [{ type: 'user' }] },
        },
      },
    },
  ],
};

test('parseOpenFgaModel: a valid model round-trips unchanged (all userset variants)', () => {
  const r = parseOpenFgaModel(RICH);
  assert(r.ok);
  assertEquals(r.value, RICH);
});

test('parseOpenFgaModel: survives a JSON.stringify → JSON.parse cycle (the D1 TEXT round-trip)', () => {
  const r = parseOpenFgaModel(JSON.parse(JSON.stringify(RICH)));
  assert(r.ok);
  assertEquals(r.value, RICH);
  // and the rehydrated model still builds (parse ∘ serialize is engine-faithful)
  assert(buildModel(r.value).ok);
});

test('parseOpenFgaModel: drops unknown extra fields (reconstructs, does not cast)', () => {
  const withJunk = {
    schema_version: '1.1',
    extra: 'ignored',
    type_definitions: [{ type: 'user', bogus: 42 }],
  };
  const r = parseOpenFgaModel(withJunk);
  assert(r.ok);
  assertEquals(r.value, { schema_version: '1.1', type_definitions: [{ type: 'user' }] });
});

test('parseOpenFgaModel: computedUserset with an explicit object round-trips', () => {
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      {
        type: 'd',
        relations: { v: { computedUserset: { relation: 'e', object: 'd:1' } } },
      },
    ],
  };
  const r = parseOpenFgaModel(model);
  assert(r.ok);
  assertEquals(r.value, model);
});

test('parseOpenFgaModel: conditions (with typed + generic parameters) round-trip', () => {
  // parse is structurally permissive — it preserves even out-of-subset param types (TYPE_NAME_LIST); the
  // in-scope subset is enforced downstream at buildModel (§15), not here.
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [{ type: 'user' }],
    conditions: {
      in_region: {
        name: 'in_region',
        expression: 'region in allowed',
        parameters: {
          region: { type_name: 'TYPE_NAME_STRING' },
          allowed: {
            type_name: 'TYPE_NAME_LIST',
            generic_types: [{ type_name: 'TYPE_NAME_STRING' }],
          },
        },
      },
    },
  };
  const r = parseOpenFgaModel(model);
  assert(r.ok);
  assertEquals(r.value, model);
});

test('parseOpenFgaModel: rejects each malformed shape with a validation error', () => {
  // One row per error branch — each names the field it breaks (covers the no-`as` guards exhaustively).
  const rel = (v: unknown) => ({
    schema_version: '1.1',
    type_definitions: [{ type: 'd', relations: { v } }],
  });
  const meta = (v: unknown) => ({
    schema_version: '1.1',
    type_definitions: [{ type: 'd', metadata: v }],
  });
  const cases: readonly unknown[] = [
    null,
    'a string',
    {},
    { schema_version: '1.0', type_definitions: [] },
    { schema_version: '1.1', type_definitions: {} },
    { schema_version: '1.1', type_definitions: [5] }, // type def not an object
    { schema_version: '1.1', type_definitions: [{}] }, // type missing
    { schema_version: '1.1', type_definitions: [{ type: 1 }] },
    { schema_version: '1.1', type_definitions: [{ type: 'd', relations: 'x' }] }, // relations not object
    rel({}), // unknown userset
    rel({ computedUserset: {} }), // computedUserset.relation missing
    rel({ computedUserset: { relation: 'r', object: 5 } }), // object not string
    rel({ tupleToUserset: 'x' }), // ttu not object
    rel({ tupleToUserset: { tupleset: {}, computedUserset: { relation: 'r' } } }), // tupleset.relation
    rel({ tupleToUserset: { tupleset: { relation: 'p' }, computedUserset: {} } }), // computed.relation
    rel({ union: {} }), // child not array
    rel({ union: { child: [5] } }), // child element not a userset object
    rel({ difference: 'x' }), // difference not object
    rel({ difference: { base: {}, subtract: { this: {} } } }), // base not a recognized userset
    meta('x'), // metadata not object
    meta({ relations: 'x' }), // metadata.relations not object
    meta({ relations: { v: 'x' } }), // relation metadata not object
    meta({ relations: { v: { directly_related_user_types: 'x' } } }), // drut not array
    meta({ relations: { v: { directly_related_user_types: [5] } } }), // ref not object
    meta({ relations: { v: { directly_related_user_types: [{ type: 'u', relation: 5 }] } } }), // relation not string
    meta({ relations: { v: { directly_related_user_types: [{ type: 'u', wildcard: 'x' }] } } }), // wildcard not object
    meta({ relations: { v: { directly_related_user_types: [{ type: 'u', condition: 5 }] } } }), // condition not string
    { schema_version: '1.1', type_definitions: [{ type: 'user' }], conditions: 'x' }, // conditions not object
    { schema_version: '1.1', type_definitions: [{ type: 'user' }], conditions: { c: {} } }, // condition missing fields
  ];
  for (const c of cases) {
    const r = parseOpenFgaModel(c);
    assert(!r.ok, `expected rejection for ${JSON.stringify(c)}`);
    assertEquals(r.error.category, 'validation');
  }
});

test('parseOpenFgaModel: rejects an over-deep rewrite (the DoS bound, not a stack overflow)', () => {
  // Build a union nested far beyond MAX_REWRITE_DEPTH (256). Parsing must REJECT, not recurse to overflow.
  let nested: unknown = { this: {} };
  for (let i = 0; i < 5000; i++) nested = { union: { child: [nested] } };
  const model = {
    schema_version: '1.1',
    type_definitions: [{ type: 'd', relations: { v: nested } }],
  };
  const r = parseOpenFgaModel(model);
  assert(!r.ok);
  assertEquals(r.error.category, 'validation');
});

test('parseOpenFgaModel: rejects an over-deep condition param type (the DoS bound, not a stack overflow)', () => {
  // A condition parameter whose `generic_types` nests far beyond MAX_REWRITE_DEPTH (256). The nested
  // generics recursion was previously UNBOUNDED (only the userset rewrite was fenced), so a hostile model
  // overflowed the stack instead of being rejected. Parsing must REJECT with a Result error, not recurse.
  let ptype: unknown = { type_name: 'int' };
  for (let i = 0; i < 5000; i++) ptype = { type_name: 'list', generic_types: [ptype] };
  const model = {
    schema_version: '1.1',
    type_definitions: [],
    conditions: {
      c: { name: 'c', expression: '1 == 1', parameters: { p: ptype } },
    },
  };
  const r = parseOpenFgaModel(model);
  assert(!r.ok);
  assertEquals(r.error.category, 'validation');
});

test('parseOpenFgaModel: structural-valid but semantically-broken parses OK yet fails to build', () => {
  // viewer uses `this` but declares no assignable types ⇒ a shape-valid model that buildModel rejects.
  const model = {
    schema_version: '1.1',
    type_definitions: [{ type: 'd', relations: { viewer: { this: {} } } }],
  };
  const parsed = parseOpenFgaModel(model);
  assert(parsed.ok, 'shape is valid — parse succeeds');
  assert(
    !buildModel(parsed.value).ok,
    'semantics are broken — build fails (the parse/build split)',
  );
});
