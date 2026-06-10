// CHECKLIST §16.5 — `@zanzibar-ts/dsl` lowers OpenFGA DSL to a `@zanzibar-ts/core` model. It must (1) produce a model
// behaviorally identical to the hand-written JSON, (2) be IR-equal to `buildModel(equivalent JSON)`, and
// (3) throw a `DslError` with the right category on a syntactically- or semantically-invalid model.

import { test } from 'vitest';
import { assertEquals, assertThrows } from '@zanzibar-ts/testkit';
import { DslError, dslToJson, modelFromDsl } from '#mod.ts';
import { buildModel } from '@zanzibar-ts/core/model/build';
import { createEngine } from '@zanzibar-ts/core';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';

const DSL = `
  model
    schema 1.1
  type user
  type group
    relations
      define member: [user, group#member]
  type document
    relations
      define editor: [user]
      define viewer: [user, group#member] or editor
`;

const EQUIVALENT_JSON: OpenFgaJsonModel = {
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
        editor: { this: {} },
        viewer: {
          union: { child: [{ this: {} }, { computedUserset: { relation: 'editor' } }] },
        },
      },
      metadata: {
        relations: {
          editor: { directly_related_user_types: [{ type: 'user' }] },
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

test('modelFromDsl builds a model whose checks match the intended semantics', async () => {
  const engine = createEngine(modelFromDsl(DSL));
  await engine.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
    { object: 'document:spec', relation: 'editor', subject: 'user:bob' },
  ]);

  // nested-group grant resolves
  assertEquals(
    await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
    { ok: true, value: true },
  );
  // editor → viewer (the `or editor` union)
  assertEquals(
    await engine.check({ object: 'document:spec', relation: 'viewer', subject: 'user:bob' }),
    { ok: true, value: true },
  );
  // a stranger is denied
  assertEquals(
    await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:zed' }),
    { ok: true, value: false },
  );
});

test('modelFromDsl is IR-equal to buildModel(equivalent JSON)', () => {
  const fromDsl = modelFromDsl(DSL);
  const fromJson = buildModel(EQUIVALENT_JSON);
  assertEquals(fromJson.ok, true);
  if (!fromJson.ok) return;
  assertEquals(fromDsl, fromJson.value);
});

test('dslToJson lowers to JSON that buildModel accepts', () => {
  const json = dslToJson(DSL);
  assertEquals(buildModel(json).ok, true);
});

test('a DSL syntax error throws DslError(category: syntax)', () => {
  const err = assertThrows(() => modelFromDsl('this is not a valid openfga model'), DslError);
  assertEquals(err.category, 'syntax');
});

test('a parseable-but-invalid model throws DslError carrying the buildModel category', () => {
  // `viewer` computes a relation `editor` that the type does not define → dangling computed userset
  const dangling = `
    model
      schema 1.1
    type user
    type document
      relations
        define viewer: editor
  `;
  const err = assertThrows(() => modelFromDsl(dangling), DslError);
  // not a syntax error — buildModel rejected it (the category comes from buildModel)
  assertEquals(err.category === 'syntax', false);
});
