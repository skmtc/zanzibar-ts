// Engine error mapping + delete path (CHECKLIST §3.7). The happy paths are covered by the driver
// golden replays and the property tests; this pins the error channel and mutation/delete behaviour.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';

const directDoc: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
  ],
};

function engineOf(json: OpenFgaJsonModel = directDoc) {
  const built = buildModel(json);
  assert(built.ok);
  return createEngine(built.value);
}

test('check on an undefined relation surfaces relation_not_found (not a throw)', async () => {
  const r = await engineOf().check({ object: 'document:1', relation: 'nope', subject: 'user:a' });
  assert(!r.ok);
  assertEquals(r.error, 'relation_not_found');
});

test('check on an undefined type surfaces type_not_found', async () => {
  const r = await engineOf().check({ object: 'ghost:1', relation: 'viewer', subject: 'user:a' });
  assert(!r.ok);
  assertEquals(r.error, 'type_not_found');
});

test('check on a malformed object string is a validation error', async () => {
  const r = await engineOf().check({ object: 'bad', relation: 'viewer', subject: 'user:a' });
  assert(!r.ok);
  assertEquals(r.error, 'validation');
});

test('check on a malformed subject string is a validation error', async () => {
  const r = await engineOf().check({ object: 'document:1', relation: 'viewer', subject: 'bad' });
  assert(!r.ok);
  assertEquals(r.error, 'validation');
});

test('expand on an undefined relation is an error; malformed object is validation', async () => {
  const missing = await engineOf().expand({ object: 'document:1', relation: 'nope' });
  assert(!missing.ok && missing.error === 'relation_not_found');
  const malformed = await engineOf().expand({ object: 'bad', relation: 'viewer' });
  assert(!malformed.ok && malformed.error === 'validation');
});

test('listObjects on a malformed subject is a validation error', async () => {
  const r = await engineOf().listObjects({ subject: 'bad', type: 'document', relation: 'viewer' });
  assert(!r.ok);
  assertEquals(r.error, 'validation');
});

test('listUsers returns the users holding the relation; malformed object is validation', async () => {
  const engine = engineOf();
  await engine.write([
    { object: 'document:1', relation: 'viewer', subject: 'user:anne' },
    { object: 'document:1', relation: 'viewer', subject: 'user:bob' },
    { object: 'document:2', relation: 'viewer', subject: 'user:carol' }, // different object — excluded
  ]);
  const r = await engine.listUsers({ object: 'document:1', relation: 'viewer', userType: 'user' });
  assert(r.ok);
  assertEquals([...r.value], ['user:anne', 'user:bob']);

  const bad = await engine.listUsers({ object: 'bad', relation: 'viewer', userType: 'user' });
  assert(!bad.ok);
  assertEquals(bad.error, 'validation');
});

test('delete removes a written tuple', async () => {
  const engine = engineOf();
  const tuple = { object: 'document:1', relation: 'viewer', subject: 'user:a' };
  await engine.write([tuple]);
  const before = await engine.check(tuple);
  assert(before.ok && before.value === true);
  await engine.delete([tuple]);
  const after = await engine.check(tuple);
  assert(after.ok && after.value === false);
});

test('write of a malformed tuple throws (genuine setup fault, not an outcome)', () => {
  let threw = false;
  try {
    // synchronous parse failure inside write's map ⇒ rejects/throws before any store call.
    void engineOf().write([{ object: 'bad', relation: 'viewer', subject: 'user:a' }]);
  } catch {
    threw = true;
  }
  assert(threw);
});

test('ours-driver surfaces a model build error as a check error', async () => {
  // viewer uses `this` but declares no assignable types ⇒ buildModel fails ⇒ driver reports validation.
  const { OursDriver } = await import('#driver/ours.ts');
  const driver = new OursDriver();
  await driver.loadModel({
    schema_version: '1.1',
    type_definitions: [{ type: 'document', relations: { viewer: { this: {} } } }],
  });
  const r = await driver.check({ object: 'document:1', relation: 'viewer', user: 'user:a' });
  assert(!r.ok);
  assertEquals(r.error, 'validation');
});
