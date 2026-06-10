// §16.3 — the schema authored via `defineModel` flows through `createEngine` so every query is type-checked
// against it. Two halves: (1) a RUNTIME test that valid typed calls behave identically to the string surface
// (typing is erased), and (2) a compile-time `_typeConstraints` function — never executed — whose
// `// @ts-expect-error` lines fail `deno check` if an invalid `(type, relation, subject-type)` ever compiles.

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import { defineModel } from '#model/define.ts';
import { createEngine } from '#engine.ts';

const authz = defineModel((t) => ({
  user: t.type(),
  group: t.type({ member: t.assign('user', 'group#member') }),
  document: t.type({
    editor: t.assign('user'),
    viewer: t.or(t.assign('user', 'group#member'), t.from('editor')),
  }),
}));

// §16.3 ceiling — distinct assignable subject types per relation, incl. a wildcard, a userset, and a
// computed-only (non-writable) relation.
const acl = defineModel((t) => ({
  user: t.type(),
  team: t.type({ member: t.assign('user') }),
  doc: t.type({
    owner: t.assign('user'), // accepts user:<id>
    shared: t.assign('user:*'), // accepts ONLY the wildcard user:*
    teamGrant: t.assign('team#member'), // accepts ONLY the userset team:<id>#member
    viewer: t.from('owner'), // computed ⇒ NOT directly writable (subject: never)
  }),
}));

test('§16.3 typed engine — valid queries compile and behave identically', async () => {
  const engine = createEngine(authz); // inferred TypedEngine<S>

  await engine.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
    { object: 'document:readme', relation: 'editor', subject: 'user:bob' },
  ]);

  assertEquals(
    await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
    { ok: true, value: true }, // via group:eng#member
  );
  assertEquals(
    await engine.check({ object: 'group:eng', relation: 'member', subject: 'user:anne' }),
    { ok: true, value: true },
  );
  assertEquals(
    await engine.listObjects({ subject: 'user:bob', type: 'document', relation: 'viewer' }),
    { ok: true, value: ['document:readme'] }, // bob is an editor ⇒ a viewer
  );
  assertEquals(
    await engine.listUsers({ object: 'document:readme', relation: 'editor', userType: 'user' }),
    { ok: true, value: ['user:bob'] },
  );
  const expanded = await engine.expand({ object: 'document:readme', relation: 'editor' });
  assertEquals(expanded.ok, true);
});

test('§16.3 ceiling — per-relation subject typing is erased at runtime (wildcard + userset writes)', async () => {
  const engine = createEngine(acl);
  await engine.write([
    { object: 'doc:a', relation: 'owner', subject: 'user:anne' },
    { object: 'doc:a', relation: 'shared', subject: 'user:*' }, // wildcard-only relation
    { object: 'team:eng', relation: 'member', subject: 'user:bob' },
    { object: 'doc:a', relation: 'teamGrant', subject: 'team:eng#member' }, // userset-only relation
  ]);

  // owner ⇒ viewer (computed) resolves
  assertEquals(await engine.check({ object: 'doc:a', relation: 'viewer', subject: 'user:anne' }), {
    ok: true,
    value: true,
  });
  // the wildcard grants any user
  assertEquals(await engine.check({ object: 'doc:a', relation: 'shared', subject: 'user:zed' }), {
    ok: true,
    value: true,
  });
  // the team userset grants its members
  assertEquals(
    await engine.check({ object: 'doc:a', relation: 'teamGrant', subject: 'user:bob' }),
    { ok: true, value: true },
  );
});

// Compile-time constraints (§16.3). This function is NEVER called — it exists only so `deno check` type-checks
// its body. Each `// @ts-expect-error` asserts that the following invalid call does NOT type-check; if the
// typing ever loosened enough to let one compile, the unused directive would itself become an error.
// (Named with a leading underscore so it is intentionally never called — only type-checked.)
function _typeConstraints() {
  const engine = createEngine(authz);

  // check — valid
  engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' });
  engine.check({ object: 'group:eng', relation: 'member', subject: 'user:anne' });
  // @ts-expect-error — 'viewerr' is not a relation of `document`
  engine.check({ object: 'document:readme', relation: 'viewerr', subject: 'user:anne' });
  // @ts-expect-error — 'member' is a `group` relation, not `document`'s
  engine.check({ object: 'document:readme', relation: 'member', subject: 'user:anne' });
  // @ts-expect-error — 'ghost' is not a declared type
  engine.check({ object: 'ghost:1', relation: 'viewer', subject: 'user:anne' });
  // @ts-expect-error — subject must be a known-type ref
  engine.check({ object: 'document:readme', relation: 'viewer', subject: 'ghost:1' });

  // listObjects — valid + invalid
  engine.listObjects({ subject: 'user:anne', type: 'document', relation: 'viewer' });
  // @ts-expect-error — 'member' is not a relation of `document`
  engine.listObjects({ subject: 'user:anne', type: 'document', relation: 'member' });
  // @ts-expect-error — 'ghost' is not a declared type
  engine.listObjects({ subject: 'user:anne', type: 'ghost', relation: 'viewer' });

  // listUsers — valid + invalid
  engine.listUsers({ object: 'document:readme', relation: 'viewer', userType: 'user' });
  // @ts-expect-error — 'member' is not a relation of `document`
  engine.listUsers({ object: 'document:readme', relation: 'member', userType: 'user' });
  // @ts-expect-error — 'ghost' is not a declared type for `userType`
  engine.listUsers({ object: 'document:readme', relation: 'viewer', userType: 'ghost' });

  // expand — valid + invalid
  engine.expand({ object: 'document:readme', relation: 'editor' });
  // @ts-expect-error — 'nope' is not a relation of `document`
  engine.expand({ object: 'document:readme', relation: 'nope' });

  // write — typed tuples (floor: object type + relation)
  engine.write([{ object: 'document:readme', relation: 'editor', subject: 'user:bob' }]);
  // @ts-expect-error — 'member' is not a relation of `document`
  engine.write([{ object: 'document:readme', relation: 'member', subject: 'user:bob' }]);
  // @ts-expect-error — 'ghost' is not a declared type
  engine.write([{ object: 'ghost:1', relation: 'editor', subject: 'user:bob' }]);

  // write — §16.3 CEILING: subject constrained to the relation's declared assignable types.
  // `document.editor` is `[user]` only — a group userset is NOT assignable to it:
  // @ts-expect-error — editor accepts `user:<id>`, not a `group#member` userset
  engine.write([{ object: 'document:readme', relation: 'editor', subject: 'group:eng#member' }]);
  // `document.viewer` is `[user, group#member]` — both forms are accepted:
  engine.write([{ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }]);
  engine.write([{ object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' }]);
  // `group.member` accepts a nested-group userset:
  engine.write([{ object: 'group:eng', relation: 'member', subject: 'group:staff#member' }]);
}

// §16.3 ceiling, exercised on the `acl` schema (wildcard / userset / computed relations).
function _ceilingConstraints() {
  const engine = createEngine(acl);

  // owner is `[user]`: a plain user id is fine; a userset or a wrong type is not.
  engine.write([{ object: 'doc:a', relation: 'owner', subject: 'user:anne' }]);
  // @ts-expect-error — owner accepts `user:<id>`, not a `team#member` userset
  engine.write([{ object: 'doc:a', relation: 'owner', subject: 'team:eng#member' }]);
  // @ts-expect-error — owner accepts `user:<id>`, not a `doc` ref
  engine.write([{ object: 'doc:a', relation: 'owner', subject: 'doc:b' }]);

  // shared is `[user:*]` (wildcard ONLY): the wildcard is accepted, a concrete user is not.
  engine.write([{ object: 'doc:a', relation: 'shared', subject: 'user:*' }]);
  // @ts-expect-error — shared accepts only the wildcard `user:*`, not a concrete `user:<id>`
  engine.write([{ object: 'doc:a', relation: 'shared', subject: 'user:anne' }]);

  // teamGrant is `[team#member]` (userset ONLY): the userset is accepted, a plain user is not.
  engine.write([{ object: 'doc:a', relation: 'teamGrant', subject: 'team:eng#member' }]);
  // @ts-expect-error — teamGrant accepts only the `team#member` userset, not a concrete `user:<id>`
  engine.write([{ object: 'doc:a', relation: 'teamGrant', subject: 'user:anne' }]);

  // viewer is computed (`from('owner')`) ⇒ no assignable types ⇒ NOT directly writable (subject: never).
  // @ts-expect-error — viewer is a computed relation and accepts no directly-written subject
  engine.write([{ object: 'doc:a', relation: 'viewer', subject: 'user:anne' }]);
}
