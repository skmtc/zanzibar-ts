# Recipe: GitHub-style repository roles

**Goal:** model an organization → repository role hierarchy like GitHub's — org owners are admins of every
repo, repo roles nest (`admin` ⊇ `writer` ⊇ `reader`), and access can be granted to a whole team at once.

This uses three building blocks from the [model toolkit](../../../README.md#the-model): `t.or` (a role
**includes** the roles below it), `t.arrow` (a repo **inherits** from its owning org), and the `team#member`
userset (grant a role to an entire team).

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { defineModel } from '@zanzibar-ts/core/model';
import { createEngine } from '@zanzibar-ts/core';

const authz = defineModel((t) => ({
  user: t.type(),

  // teams can nest (a team can be a member of another team)
  team: t.type({ member: t.assign('user', 'team#member') }),

  organization: t.type({ owner: t.assign('user') }),

  repository: t.type({
    owner_org: t.assign('organization'),
    // an admin is assigned directly/by team, OR is an owner of the repo's organization
    admin: t.or(t.assign('user', 'team#member'), t.arrow('owner_org', 'owner')),
    // a writer is assigned directly/by team, OR is an admin
    writer: t.or(t.assign('user', 'team#member'), t.from('admin')),
    // a reader is assigned directly/by team, OR is a writer
    reader: t.or(t.assign('user', 'team#member'), t.from('writer')),
  }),
}));

const engine = createEngine(authz);
await engine.write([
  { object: 'organization:acme', relation: 'owner', subject: 'user:alice' },
  { object: 'repository:api', relation: 'owner_org', subject: 'organization:acme' },
  // grant the whole platform team write access to the repo
  { object: 'team:platform', relation: 'member', subject: 'user:bob' },
  { object: 'repository:api', relation: 'writer', subject: 'team:platform#member' },
]);

// alice owns the org, so she is an admin of the repo — and therefore also a reader (admin → writer → reader):
assertEquals(
  await engine.check({ object: 'repository:api', relation: 'admin', subject: 'user:alice' }),
  { ok: true, value: true },
);
assertEquals(
  await engine.check({ object: 'repository:api', relation: 'reader', subject: 'user:alice' }),
  { ok: true, value: true },
);

// bob is a writer via the team, so he reads too — but he is NOT an admin:
assertEquals(
  await engine.check({ object: 'repository:api', relation: 'reader', subject: 'user:bob' }),
  { ok: true, value: true },
);
assertEquals(
  await engine.check({ object: 'repository:api', relation: 'admin', subject: 'user:bob' }),
  { ok: true, value: false },
);

// who can read the repo? both, derived through the role hierarchy:
assertEquals(
  await engine.listUsers({ object: 'repository:api', relation: 'reader', userType: 'user' }),
  { ok: true, value: ['user:alice', 'user:bob'] },
);
```

## Why it works

- **Role hierarchy via `t.from`.** `reader = … or admin` means every check for `reader` also resolves `writer`
  and `admin`. You write the grant once (at the highest applicable role) and the lower roles follow.
- **Org inheritance via `t.arrow`.** `t.arrow('owner_org', 'owner')` follows the repo's `owner_org` tuple to the
  organization and checks `owner` **there** — so org owners get repo admin without a per-repo tuple.
- **Team grants via usersets.** Writing `repository:api#writer @ team:platform#member` grants write to every
  current and future member of `team:platform` — including members of nested teams.

See also the [write-on-resource-create recipe](./write-on-resource-create.md) for keeping these tuples in sync
as repos and orgs are created in your app.
