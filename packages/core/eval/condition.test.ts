// §15.5 — conditions at the engine level: a conditioned tuple grants only when its CEL condition holds for
// the request context; a missing required parameter is an ERROR (not a deny); the tuple's write-time baked
// context WINS over the request context (the request only fills params the tuple left unset — OpenFGA
// semantics, verified live in §15.6); contextual tuples participate ephemerally; and listObjects / listUsers
// honour conditions through the shared check path. Plus the additivity guarantee: an unconditioned model is
// unaffected by (the absence/presence of) a context.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { createEngine, type Engine } from '#engine.ts';

const CONDITIONED: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: {
        relations: {
          viewer: { directly_related_user_types: [{ type: 'user', condition: 'x_less_than' }] },
        },
      },
    },
  ],
  conditions: {
    x_less_than: {
      name: 'x_less_than',
      expression: 'x < 100',
      parameters: { x: { type_name: 'TYPE_NAME_INT' } },
    },
  },
};

function conditionedEngine(): Engine {
  const built = buildModel(CONDITIONED);
  if (!built.ok) throw new Error(built.error.message);
  return createEngine(built.value);
}

test('§15.5 conditioned tuple: context satisfies → allow, fails → deny', async () => {
  const engine = conditionedEngine();
  await engine.write([
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      condition: { name: 'x_less_than' },
    },
  ]);

  const allow = await engine.check({
    object: 'document:1',
    relation: 'viewer',
    subject: 'user:jon',
    context: { x: 10 },
  });
  assertEquals(allow, { ok: true, value: true });

  const deny = await engine.check({
    object: 'document:1',
    relation: 'viewer',
    subject: 'user:jon',
    context: { x: 101 },
  });
  assertEquals(deny, { ok: true, value: false });
});

test('§15.5 a missing required parameter is an ERROR (condition_error), not a deny', async () => {
  const engine = conditionedEngine();
  await engine.write([
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      condition: { name: 'x_less_than' },
    },
  ]);

  const result = await engine.check({
    object: 'document:1',
    relation: 'viewer',
    subject: 'user:jon',
  }); // no context → `x` unbound
  assertEquals(result, { ok: false, error: 'condition_error' });
});

test('§15.5 the baked tuple context WINS over the request context (OpenFGA semantics, §15.6)', async () => {
  const engine = conditionedEngine();
  await engine.write([
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      condition: { name: 'x_less_than', context: { x: 10 } }, // baked at write
    },
  ]);

  // No request context → the baked x=10 satisfies x<100.
  assertEquals(
    await engine.check({ object: 'document:1', relation: 'viewer', subject: 'user:jon' }),
    { ok: true, value: true },
  );
  // A conflicting request value is IGNORED — the write-time baked x=10 wins (verified live vs cel-go, §15.6).
  assertEquals(
    await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      context: { x: 500 },
    }),
    { ok: true, value: true },
  );
});

test('§15.5 the request context FILLS a parameter the baked context does not freeze', async () => {
  const engine = conditionedEngine();
  await engine.write([
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      condition: { name: 'x_less_than', context: {} }, // baked, but leaves x unset
    },
  ]);
  assertEquals(
    await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      context: { x: 5 },
    }),
    { ok: true, value: true },
  );
  assertEquals(
    await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      context: { x: 500 },
    }),
    { ok: true, value: false },
  );
});

test('§15.5 contextual tuples participate ephemerally and are never persisted', async () => {
  const built = buildModel({
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations: { viewer: { this: {} } },
        metadata: {
          relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } },
        },
      },
    ],
  });
  assert(built.ok);
  const engine = createEngine(built.value);

  // No stored tuple — the grant exists only via the contextual tuple.
  const withCtx = await engine.check({
    object: 'document:1',
    relation: 'viewer',
    subject: 'user:jon',
    contextualTuples: [{ object: 'document:1', relation: 'viewer', subject: 'user:jon' }],
  });
  assertEquals(withCtx, { ok: true, value: true });

  // Without it, the same check is false — the contextual tuple was not persisted.
  const without = await engine.check({
    object: 'document:1',
    relation: 'viewer',
    subject: 'user:jon',
  });
  assertEquals(without, { ok: true, value: false });
});

test('§15.5 a conditioned contextual tuple is gated by its condition', async () => {
  const engine = conditionedEngine(); // viewer: [user with x_less_than]
  const base = {
    object: 'document:9',
    relation: 'viewer',
    subject: 'user:amy',
  } as const;
  const contextualTuples = [{ ...base, condition: { name: 'x_less_than' } }];

  assertEquals(await engine.check({ ...base, contextualTuples, context: { x: 5 } }), {
    ok: true,
    value: true,
  });
  assertEquals(await engine.check({ ...base, contextualTuples, context: { x: 5000 } }), {
    ok: true,
    value: false,
  });
});

test('§15.5 listObjects honours per-tuple conditions', async () => {
  const engine = conditionedEngine();
  await engine.write([
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      condition: { name: 'x_less_than', context: { x: 10 } },
    },
    {
      object: 'document:2',
      relation: 'viewer',
      subject: 'user:jon',
      condition: { name: 'x_less_than', context: { x: 500 } },
    },
  ]);
  const result = await engine.listObjects({
    subject: 'user:jon',
    type: 'document',
    relation: 'viewer',
  });
  assertEquals(result, { ok: true, value: ['document:1'] }); // document:2's baked x=500 fails x<100
});

test('§15.5 listUsers honours per-tuple conditions', async () => {
  const engine = conditionedEngine();
  await engine.write([
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      condition: { name: 'x_less_than', context: { x: 10 } },
    },
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:amy',
      condition: { name: 'x_less_than', context: { x: 500 } },
    },
  ]);
  const result = await engine.listUsers({
    object: 'document:1',
    relation: 'viewer',
    userType: 'user',
  });
  assertEquals(result, { ok: true, value: ['user:jon'] });
});

test('§15.5 additivity: an unconditioned model is unaffected by a context', async () => {
  const built = buildModel({
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations: { viewer: { this: {} } },
        metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
      },
    ],
  });
  assert(built.ok);
  const engine = createEngine(built.value);
  await engine.write([{ object: 'document:1', relation: 'viewer', subject: 'user:jon' }]);

  // A context is simply ignored when no restriction is conditioned (byte-identical to the pre-§15 path).
  assertEquals(
    await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      context: { x: 1 },
    }),
    { ok: true, value: true },
  );
  assertEquals(
    await engine.check({ object: 'document:1', relation: 'viewer', subject: 'user:nobody' }),
    { ok: true, value: false },
  );
});

// §15.5 × C9 — the SAME condition gate must apply on a tuple-to-userset (arrow) hop. `resolveTtu` reads the
// tupleset relation's tuples directly, so a condition on `[folder with x_less_than]` has to be evaluated
// there too; otherwise an expired/false-conditioned parent link is a permanent unconditional grant.
const TTU_CONDITIONED: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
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
          tupleToUserset: {
            tupleset: { relation: 'parent' },
            computedUserset: { relation: 'viewer' },
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'folder', condition: 'x_less_than' }] },
          viewer: { directly_related_user_types: [] },
        },
      },
    },
  ],
  conditions: {
    x_less_than: {
      name: 'x_less_than',
      expression: 'x < 100',
      parameters: { x: { type_name: 'TYPE_NAME_INT' } },
    },
  },
};

test('§15.5 conditioned TUPLESET: the arrow hop honours the parent link condition', async () => {
  const built = buildModel(TTU_CONDITIONED);
  assert(built.ok);
  const engine = createEngine(built.value);
  await engine.write([
    {
      object: 'document:1',
      relation: 'parent',
      subject: 'folder:1',
      condition: { name: 'x_less_than' },
    },
    { object: 'folder:1', relation: 'viewer', subject: 'user:jon' },
  ]);

  // Condition satisfied → the arrow grants.
  assertEquals(
    await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      context: { x: 10 },
    }),
    { ok: true, value: true },
  );

  // Condition violated → the parent link must NOT grant.
  assertEquals(
    await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:jon',
      context: { x: 101 },
    }),
    { ok: true, value: false },
  );
});
