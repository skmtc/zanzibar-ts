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
import { MemoryStore } from '#store/memory.ts';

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

// §15.5 — a DECLARED condition is a REQUIREMENT, not an option the tuple may decline. `[user with cond]`
// admits only tuples that actually carry `cond`; a tuple stored without one — or carrying a condition that
// restriction does not declare — is not assignable to it and must not grant. This is the SAME orphaning rule
// §9.18 applies to types, extended to the condition the restriction names. Distinct from the documented
// gotcha in the other direction (a relation declaring NO condition ignores a tuple's condition), which is
// unchanged — the additivity test above still passes.
test('§15.5 a tuple with NO condition does not satisfy a `[user with cond]` restriction', async () => {
  const engine = conditionedEngine(); // viewer: [user with x_less_than]
  await engine.write([{ object: 'document:1', relation: 'viewer', subject: 'user:mallory' }]);

  assertEquals(
    await engine.check({ object: 'document:1', relation: 'viewer', subject: 'user:mallory' }),
    { ok: true, value: false },
  );
  // A context that WOULD satisfy the condition must not rescue it: the tuple never carried the grant.
  assertEquals(
    await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:mallory',
      context: { x: 1 },
    }),
    { ok: true, value: false },
  );
});

test('§15.5 a tuple carrying an UNDECLARED condition does not satisfy the restriction', async () => {
  const built = buildModel({
    ...CONDITIONED,
    conditions: {
      ...CONDITIONED.conditions,
      always_true: { name: 'always_true', expression: 'true', parameters: {} },
    },
  });
  assert(built.ok);
  const engine = createEngine(built.value);
  // `viewer` declares only `[user with x_less_than]`; the tuple picks a different (globally declared)
  // condition. The tuple does not get to choose which gate it is judged by.
  await engine.write([
    {
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:mallory',
      condition: { name: 'always_true' },
    },
  ]);
  assertEquals(
    await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:mallory',
      context: { x: 1 },
    }),
    { ok: true, value: false },
  );
});

test('§15.5 model evolution: adding `with cond` orphans existing unconditioned tuples', async () => {
  // The trigger that needs no attacker: a trusted operator narrows [user] → [user with x_less_than],
  // expecting existing grants to become conditional.
  const store = new MemoryStore();
  const v1 = buildModel({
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
  assert(v1.ok);
  const before = createEngine(v1.value, { store });
  await before.write([{ object: 'document:1', relation: 'viewer', subject: 'user:anne' }]);
  assertEquals(
    await before.check({ object: 'document:1', relation: 'viewer', subject: 'user:anne' }),
    { ok: true, value: true },
  );

  // Same store, v2 of the model. anne's now-orphaned tuple must stop granting rather than keep permanent
  // unconditional access (docs/guide/concepts/limits-and-gotchas.md — narrowing orphans tuples at read time).
  const v2 = buildModel(CONDITIONED);
  assert(v2.ok);
  const after = createEngine(v2.value, { store });
  assertEquals(
    await after.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:anne',
      context: { x: 1 },
    }),
    { ok: true, value: false },
  );
});
