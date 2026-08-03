// listUsers concrete cases (CHECKLIST §14) — the mirror of listObjects-completeness. Pins the direct +
// indirect (via group) + exclusion paths and the DEFINITIONAL property `listUsers == { s : check(s) }` over
// the direct-user candidate set, on hand-known models. The cross-oracle `ours == reference` property lives in
// property.test.ts.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';
import { MemoryStore } from '#store/memory.ts';
import { parseObjectRef, serializeSubject } from '#tuple/tuple.ts';
import { DEFAULT_MAX_DEPTH, DEFAULT_MAX_STEPS } from '#eval/context.ts';
import { listUsers } from '#eval/list-users.ts';

// group.member = direct user OR group#member; document.viewer = (user|group#member) but not banned.
const MODEL: OpenFgaJsonModel = {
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
        banned: { this: {} },
        viewer: {
          difference: { base: { this: {} }, subtract: { computedUserset: { relation: 'banned' } } },
        },
      },
      metadata: {
        relations: {
          banned: { directly_related_user_types: [{ type: 'user' }] },
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const obj = (s: string) => {
  const r = parseObjectRef(s);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

function setup() {
  const built = buildModel(MODEL);
  if (!built.ok) throw new Error(built.error.message);
  const store = new MemoryStore();
  const engine = createEngine(built.value, { store });
  const ctx = {
    model: built.value,
    store,
    maxDepth: DEFAULT_MAX_DEPTH,
    maxSteps: DEFAULT_MAX_STEPS,
  };
  return { engine, ctx, store };
}

test('listUsers: direct + indirect (via group) users, exclusion subtracted', async () => {
  const { engine, ctx } = setup();
  await engine.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    { object: 'group:eng', relation: 'member', subject: 'group:lead#member' },
    { object: 'group:lead', relation: 'member', subject: 'user:carol' },
    { object: 'document:readme', relation: 'viewer', subject: 'user:dave' }, // direct
    { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' }, // anne + carol (nested)
    { object: 'document:readme', relation: 'banned', subject: 'user:dave' }, // dave excluded
  ]);

  const users = await listUsers(ctx, {
    object: obj('document:readme'),
    relation: 'viewer',
    userType: 'user',
  });
  // anne (direct member), carol (nested group), NOT dave (banned), NOT bob (no tuple).
  assertEquals([...users], ['user:anne', 'user:carol']);
});

test('listUsers: empty when no user holds the relation', async () => {
  const { engine, ctx } = setup();
  await engine.write([{ object: 'document:readme', relation: 'banned', subject: 'user:anne' }]);
  // anne appears (banned) but does not hold viewer.
  const users = await listUsers(ctx, {
    object: obj('document:readme'),
    relation: 'viewer',
    userType: 'user',
  });
  assertEquals([...users], []);
});

test('listUsers == { s : check(s) } over the direct-user candidate set (definitional)', async () => {
  const { engine, ctx, store } = setup();
  await engine.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
    { object: 'document:readme', relation: 'viewer', subject: 'user:bob' },
    { object: 'document:readme', relation: 'banned', subject: 'user:bob' },
  ]);

  const fromListUsers = await listUsers(ctx, {
    object: obj('document:readme'),
    relation: 'viewer',
    userType: 'user',
  });

  // Independently: every direct user candidate, filtered by check.
  const candidates = await store.directSubjectsOfType('user');
  const fromCheck: string[] = [];
  for (const s of candidates) {
    const r = await engine.check({
      object: 'document:readme',
      relation: 'viewer',
      subject: serializeSubject(s),
    });
    assert(r.ok);
    if (r.value) fromCheck.push(serializeSubject(s));
  }
  assertEquals([...fromListUsers], [...fromCheck].sort());
});
