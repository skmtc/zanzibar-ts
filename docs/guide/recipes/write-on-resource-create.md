# Recipe: write tuples when a resource is created

**Goal:** keep the authorization graph in sync with your domain — when your app creates a document, folder, or
project, immediately write the relationships that describe who can access it (its owner, its parent, the team
it belongs to).

The pattern is simple: wrap `engine.write` in a small domain function that your resource-creation code calls in
the same transaction-ish flow. The tuples are the data; write them as the resource comes into existence.

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const authz = defineModel((t) => ({
  user: t.type(),
  folder: t.type({ owner: t.assign('user') }),
  document: t.type({
    parent: t.assign('folder'),
    owner: t.assign('user'),
    viewer: t.or(t.assign('user'), t.from('owner'), t.arrow('parent', 'owner')),
  }),
}));

const engine = createEngine(authz);

// A domain function: creating a document also records its owner and parent in the authz graph.
async function createDocument(
  id: string,
  opts: { owner: string; parent: string },
): Promise<void> {
  // ... persist the document row in your primary database ...
  await engine.write([
    { object: `document:${id}`, relation: 'owner', subject: `user:${opts.owner}` },
    { object: `document:${id}`, relation: 'parent', subject: `folder:${opts.parent}` },
  ]);
}

// elsewhere: the folder already has an owner
await engine.write([{ object: 'folder:specs', relation: 'owner', subject: 'user:dana' }]);

// your app creates a document — and its access graph is written in the same step
await createDocument('rfc-1', { owner: 'erin', parent: 'specs' });

// the owner can view it (owner → viewer):
assertEquals(
  await engine.check({ object: 'document:rfc-1', relation: 'viewer', subject: 'user:erin' }),
  { ok: true, value: true },
);

// and the folder owner inherits view through `parent` (arrow → folder owner):
assertEquals(
  await engine.check({ object: 'document:rfc-1', relation: 'viewer', subject: 'user:dana' }),
  { ok: true, value: true },
);
```

## Tips

- **`write` is idempotent.** Re-writing the same tuple is a no-op, so a retried create or an at-least-once queue
  delivery will not corrupt the graph.
- **Mirror deletes too.** When a resource is deleted or re-parented, call `engine.delete([...])` (and write the
  new parent) so stale grants do not linger.
- **Consistency token.** `write` returns a [`ConsistencyToken`](../concepts/consistency.md); pass it to a
  follow-up read that must observe this write (`engine.check(req, { mode: 'at-least-as-fresh', token })`) when
  using a persistent store.
