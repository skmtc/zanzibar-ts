# Recipe: migrate an OpenFGA DSL model

**Goal:** you already have an authorization model written in OpenFGA's DSL (the `model … schema 1.1 …` text)
and you want to run it on `@zanzibar-ts/core` without rewriting it by hand.

The optional **`@zanzibar-ts/dsl`** package lowers DSL text straight to a validated `@zanzibar-ts/core` model. It wraps
`@openfga/syntax-transformer`, so the parse is byte-faithful to what OpenFGA itself ingests.

```ts
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { modelFromDsl } from '@zanzibar-ts/dsl';
import { createEngine } from '@zanzibar-ts/core';

// paste your existing OpenFGA DSL verbatim
const model = modelFromDsl(`
  model
    schema 1.1
  type user
  type group
    relations
      define member: [user, group#member]
  type document
    relations
      define editor: [user, group#member]
      define viewer: [user, group#member] or editor
`);

const engine = createEngine(model);
await engine.write([
  { object: 'group:eng', relation: 'member', subject: 'user:anne' },
  { object: 'document:readme', relation: 'editor', subject: 'group:eng#member' },
]);

// editors are viewers (the `or editor` union), and the grant flows through the group:
assertEquals(
  await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
  { ok: true, value: true },
);
```

`modelFromDsl` throws a `DslError` if the text doesn't parse (`category: 'syntax'`) or if it parses but is
semantically invalid (a dangling reference, a bad rewrite — carrying the underlying `buildModel` category), so
a broken model fails loudly at load. Need just the JSON? `dslToJson(dsl)` (imported from `@zanzibar-ts/dsl`,
same as `modelFromDsl`) returns the OpenFGA JSON model without validating.

## Why this is a separate package

`@zanzibar-ts/dsl` is **not** part of `@zanzibar-ts/core` and is never in its bundle — the syntax-transformer (and its OpenFGA
SDK dependency) is large, and the edge bundle must stay small. Use `@zanzibar-ts/dsl` at build time, or once to port a
model. For models authored fresh, prefer the typed
[`defineModel` builder](../../../README.md#the-model) — it's checked by `tsc`, has no heavy dependency, and
makes your queries [type-safe](../../../README.md#type-safety).

```sh
npm install @zanzibar-ts/dsl @zanzibar-ts/core           # Node / Bun  (once published)
```

> `@zanzibar-ts/dsl` bundles `@openfga/sdk` into its dependency closure (via a side-effect import) to work around an
> upstream bug: `@openfga/syntax-transformer` `require()`s the SDK internally but declares it in neither its
> `dependencies` nor `peerDependencies`. So the install above is self-contained — no manual peer to add.
> `@zanzibar-ts/dsl` is **pre-release and not yet on npm**; use it from a local checkout (`pnpm pack`) for now.
