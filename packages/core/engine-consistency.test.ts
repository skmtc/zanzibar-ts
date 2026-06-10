// §11 consistency at the engine surface. `write` returns a token; a `check` presented that token (mode
// `at-least-as-fresh`) must observe the write — the zookie round-trip. And the monotonic-read law: an OLDER
// token still sees NEWER data (a token is a freshness FLOOR, not a snapshot). Run against BOTH the default
// in-memory store (wrapped in FreshSessionStore) and `D1Store` over the node:sqlite shim, so the additive
// consistency plumbing is proven backend-uniform offline (no Workers / Miniflare).

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import { buildModel } from '#model/build.ts';
import { createEngine, type Engine } from '#engine.ts';
import { MemoryStore } from '#store/memory.ts';
import { D1Store } from '#store/d1.ts';
import { makeSqliteD1 } from '#store/d1-sqlite.ts';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';

const MODEL: OpenFgaJsonModel = {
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
};

function engineOver(backend: 'memory' | 'd1'): Engine {
  const built = buildModel(MODEL);
  if (!built.ok) throw new Error(built.error.message);
  const store = backend === 'memory' ? new MemoryStore() : new D1Store(makeSqliteD1());
  return createEngine(built.value, { store });
}

for (const backend of ['memory', 'd1'] as const) {
  test(`[${backend}] write returns a token; check with that token observes the write`, async () => {
    const engine = engineOver(backend);
    const before = await engine.check({
      object: 'document:1',
      relation: 'viewer',
      subject: 'user:a',
    });
    assertEquals(before, { ok: true, value: false });

    const token = await engine.write([
      {
        object: 'document:1',
        relation: 'viewer',
        subject: 'user:a',
      },
    ]);
    assertEquals(typeof token, 'string');

    const after = await engine.check(
      { object: 'document:1', relation: 'viewer', subject: 'user:a' },
      { mode: 'at-least-as-fresh', token },
    );
    assertEquals(after, { ok: true, value: true }, 'the token-fresh read sees the write');
  });

  test(`[${backend}] full-consistency and default reads also see a completed write`, async () => {
    const engine = engineOver(backend);
    await engine.write([{ object: 'document:1', relation: 'viewer', subject: 'user:a' }]);
    const q = { object: 'document:1', relation: 'viewer', subject: 'user:a' };
    assertEquals(await engine.check(q), { ok: true, value: true }, 'default (minimize-latency)');
    assertEquals(
      await engine.check(q, { mode: 'full-consistency' }),
      { ok: true, value: true },
      'full-consistency',
    );
  });

  test(`[${backend}] monotonic read: an OLDER token still sees NEWER writes`, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 0, max: 50 }), { minLength: 2, maxLength: 8 }),
        async (ids) => {
          const engine = engineOver(backend);
          // The token from the FIRST write is the oldest; reads presented it must observe ALL later writes.
          const firstToken = await engine.write([
            { object: `document:${ids[0]}`, relation: 'viewer', subject: 'user:a' },
          ]);
          for (const id of ids.slice(1)) {
            await engine.write([
              {
                object: `document:${id}`,
                relation: 'viewer',
                subject: 'user:a',
              },
            ]);
          }
          for (const id of ids) {
            const r = await engine.check(
              { object: `document:${id}`, relation: 'viewer', subject: 'user:a' },
              { mode: 'at-least-as-fresh', token: firstToken },
            );
            assertEquals(r, { ok: true, value: true });
          }
        },
      ),
      { numRuns: 100 },
    );
  });
}
