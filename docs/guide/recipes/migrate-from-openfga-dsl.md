# Recipe: migrate an OpenFGA DSL model

**Goal:** you already have an authorization model written in OpenFGA's DSL (the `model … schema 1.1 …` text)
and you want to run it on `@zts/core` without rewriting it by hand.

The optional **`@zts/dsl`** package lowers DSL text straight to a validated `@zts/core` model. It wraps
`@openfga/syntax-transformer`, so the parse is byte-faithful to what OpenFGA itself ingests.

```ts
import { assertEquals } from '@std/assert';
import { modelFromDsl } from '@zts/dsl';
import { createEngine } from '@zts/core';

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
a broken model fails loudly at load. Need just the JSON? `dslToJson(dsl)` returns the OpenFGA JSON model
without validating.

## Why this is a separate package

`@zts/dsl` is **not** part of `@zts/core` and is never in its bundle — the syntax-transformer (and its OpenFGA
SDK dependency) is large, and the edge bundle must stay small. Use `@zts/dsl` at build time, or once to port a
model. For models authored fresh, prefer the typed
[`defineModel` builder](../../../README.md#the-model) — it's checked by `tsc`, has no heavy dependency, and
makes your queries [type-safe](../../../README.md#type-safety).

```sh
# @zts/dsl wraps @openfga/syntax-transformer, which has an UNDECLARED runtime dependency on
# @openfga/sdk (it `require()`s the SDK internally but lists it in neither dependencies nor
# peerDependencies — an upstream packaging bug). You must add the SDK yourself, pinned to the
# version @zts/dsl is verified against:
deno add jsr:@zts/dsl npm:@openfga/sdk@0.9.6      # Deno        (once published)
npx jsr add @zts/dsl && npm i @openfga/sdk@0.9.6  # Node / Bun  (once published)
```

> Without `@openfga/sdk` present, the first call into `modelFromDsl`/`dslToJson` throws
> `Cannot find module '@openfga/sdk/dist/utils'`. `@zts/core` and `@zts/model` have **no** such requirement —
> this is specific to the DSL bridge. Like `@zts/core`, `@zts/dsl` is **pre-release and not yet on public JSR**;
> use it from a local checkout / private registry for now.
