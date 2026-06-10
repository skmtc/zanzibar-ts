/**
 * A runnable end-to-end example for `@zanzibar-ts/core` — the README quickstart as a real program.
 *
 * Run it from the repo root with:
 *
 *   deno task example
 *   # or directly:
 *   deno run examples/quickstart.ts
 *
 * It defines a model, creates an in-memory engine, writes relationships, and runs check / list / conditioned
 * queries — asserting each result, so this file doubles as a smoke test of the public API surface.
 */

import { assertEquals } from '@zanzibar-ts/testkit';
import { condition, defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

// --- 1. Define the model (typed; checked by `tsc`) ------------------------------------------------------

const authz = defineModel(
  (t) => ({
    user: t.type(),

    // a group's members are users, or members of nested groups
    group: t.type({ member: t.assign('user', 'group#member') }),

    folder: t.type({ viewer: t.assign('user', 'group#member') }),

    document: t.type({
      parent: t.assign('folder'),
      // editors are users/groups directly, OR a user under the `unexpired` condition (ABAC; see §6)
      editor: t.assign('user', 'group#member', t.with('user', 'unexpired')),
      // a viewer is assigned directly, OR an editor, OR a viewer of the parent folder,
      // but a banned user is never a viewer
      viewer: t.butNot(
        t.or(t.assign('user', 'group#member'), t.from('editor'), t.arrow('parent', 'viewer')),
        t.from('banned'),
      ),
      banned: t.assign('user'),
    }),
  }),
  {
    // an ABAC condition: a grant that lapses after a deadline
    conditions: {
      unexpired: condition('now < expiry', { now: 'timestamp', expiry: 'timestamp' }),
    },
  },
);

// --- 2. Create an in-memory engine ----------------------------------------------------------------------

const engine = createEngine(authz);

// --- 3. Write relationships -----------------------------------------------------------------------------

await engine.write([
  { object: 'group:eng', relation: 'member', subject: 'user:anne' },
  { object: 'folder:handbook', relation: 'viewer', subject: 'group:eng#member' },
  { object: 'document:readme', relation: 'parent', subject: 'folder:handbook' },
  { object: 'document:readme', relation: 'editor', subject: 'user:bob' },
  { object: 'document:readme', relation: 'banned', subject: 'user:carol' },
]);

// --- 4. Check -------------------------------------------------------------------------------------------

// anne views the readme by inheriting from the folder she can view (via the eng group):
const anne = await engine.check({
  object: 'document:readme',
  relation: 'viewer',
  subject: 'user:anne',
});
assertEquals(anne, { ok: true, value: true });
console.log('anne can view document:readme?', anne.ok && anne.value); // true

// bob is an editor, and editors can view:
const bob = await engine.check({
  object: 'document:readme',
  relation: 'viewer',
  subject: 'user:bob',
});
assertEquals(bob, { ok: true, value: true });
console.log('bob can view document:readme?', bob.ok && bob.value); // true

// carol is banned — exclusion wins even if she were otherwise granted:
await engine.write([{ object: 'document:readme', relation: 'editor', subject: 'user:carol' }]);
const carol = await engine.check({
  object: 'document:readme',
  relation: 'viewer',
  subject: 'user:carol',
});
assertEquals(carol, { ok: true, value: false });
console.log('carol (banned) can view document:readme?', carol.ok && carol.value); // false

// --- 5. List — the reverse questions --------------------------------------------------------------------

const docs = await engine.listObjects({
  subject: 'user:anne',
  type: 'document',
  relation: 'viewer',
});
assertEquals(docs, { ok: true, value: ['document:readme'] });
console.log('documents anne can view:', docs.ok ? docs.value : docs.error);

const viewers = await engine.listUsers({
  object: 'document:readme',
  relation: 'viewer',
  userType: 'user',
});
assertEquals(viewers, { ok: true, value: ['user:anne', 'user:bob'] });
console.log('users who can view document:readme:', viewers.ok ? viewers.value : viewers.error);

// --- 6. Conditions (ABAC) -------------------------------------------------------------------------------

await engine.write([
  {
    object: 'document:secret',
    relation: 'editor',
    subject: 'user:dana',
    condition: { name: 'unexpired', context: { expiry: '2026-12-31T00:00:00Z' } },
  },
]);

// before expiry → allow
const before = await engine.check({
  object: 'document:secret',
  relation: 'viewer',
  subject: 'user:dana',
  context: { now: '2026-06-09T00:00:00Z' },
});
assertEquals(before, { ok: true, value: true });
console.log('dana (before expiry) can view document:secret?', before.ok && before.value); // true

// missing the `now` parameter → condition_error (not a silent deny)
const missing = await engine.check({
  object: 'document:secret',
  relation: 'viewer',
  subject: 'user:dana',
});
assertEquals(missing, { ok: false, error: 'condition_error' });
console.log('dana without `now` →', missing.ok ? missing.value : missing.error); // condition_error

console.log('\n✓ all assertions passed');
