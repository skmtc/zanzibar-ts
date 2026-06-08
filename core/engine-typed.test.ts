// §16.3 — the schema authored via `defineModel` flows through `createEngine` so every query is type-checked
// against it. Two halves: (1) a RUNTIME test that valid typed calls behave identically to the string surface
// (typing is erased), and (2) a compile-time `_typeConstraints` function — never executed — whose
// `// @ts-expect-error` lines fail `deno check` if an invalid `(type, relation, subject-type)` ever compiles.

import { assertEquals } from '@std/assert';
import { defineModel } from '@/model/define.ts';
import { createEngine } from '@/engine.ts';

const authz = defineModel((t) => ({
  user: t.type(),
  group: t.type({ member: t.assign('user', 'group#member') }),
  document: t.type({
    editor: t.assign('user'),
    viewer: t.or(t.assign('user', 'group#member'), t.from('editor')),
  }),
}));

Deno.test('§16.3 typed engine — valid queries compile and behave identically', async () => {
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

  // write — typed tuples
  engine.write([{ object: 'document:readme', relation: 'editor', subject: 'user:bob' }]);
  // @ts-expect-error — 'member' is not a relation of `document`
  engine.write([{ object: 'document:readme', relation: 'member', subject: 'user:bob' }]);
  // @ts-expect-error — 'ghost' is not a declared type
  engine.write([{ object: 'ghost:1', relation: 'editor', subject: 'user:bob' }]);
}
