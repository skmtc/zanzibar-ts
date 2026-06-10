// §11 consistency primitives. `FreshSessionStore` gives a plain store always-fresh session semantics with a
// monotonic stamp token; `isSessionStore` is the engine's capability probe. These pin the seam in isolation;
// the engine-level round-trip + monotonicity laws live in `engine-consistency.test.ts`.

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import type { ObjectRef, Tuple } from '#tuple/types.ts';
import { MemoryStore } from '#store/memory.ts';
import { D1Store } from '#store/d1.ts';
import { makeSqliteD1 } from '#store/d1-sqlite.ts';
import { FreshSessionStore, isSessionStore } from '#store/session.ts';

const doc = (id: string): ObjectRef => ({ type: 'document', id });

test('isSessionStore: D1Store is one, a plain MemoryStore is not', () => {
  assertEquals(isSessionStore(new D1Store(makeSqliteD1())), true);
  assertEquals(isSessionStore(new MemoryStore()), false);
  assertEquals(isSessionStore(new FreshSessionStore(new MemoryStore())), true);
});

test('FreshSessionStore: delegates data ops transparently (always-fresh reads see writes)', async () => {
  const store = new FreshSessionStore(new MemoryStore());
  await store.write([
    {
      object: doc('1'),
      relation: 'viewer',
      subject: { kind: 'direct', type: 'user', id: 'a' },
    },
  ]);
  const subjects = await store.subjectsFor(doc('1'), 'viewer');
  assertEquals(subjects, [{ kind: 'direct', type: 'user', id: 'a' }]);
  // a session's reads observe the write regardless of mode (single process is fully consistent)
  const s = store.session({ mode: 'minimize-latency' });
  assertEquals(await s.store.subjectsFor(doc('1'), 'viewer'), subjects);
});

test('FreshSessionStore: the bookmark stamp advances monotonically across writes', async () => {
  const store = new FreshSessionStore(new MemoryStore());
  const t = (id: string): Tuple => ({
    object: doc(id),
    relation: 'v',
    subject: { kind: 'direct', type: 'user', id },
  });

  const before = await store.session({ mode: 'minimize-latency' }).bookmark();
  // write THROUGH a session so the bookmark reflects it (the engine's write path)
  const s1 = store.session({ mode: 'full-consistency' });
  await s1.store.write([t('a')]);
  const after1 = await s1.bookmark();
  const s2 = store.session({ mode: 'full-consistency' });
  await s2.store.write([t('b')]);
  const after2 = await s2.bookmark();

  assertEquals(Number(after1) > Number(before), true, 'a write advances the stamp');
  assertEquals(Number(after2) > Number(after1), true, 'a second write advances it again');
});

test('FreshSessionStore: reset clears data and the stamp', async () => {
  const store = new FreshSessionStore(new MemoryStore());
  await store.write([
    {
      object: doc('1'),
      relation: 'viewer',
      subject: { kind: 'direct', type: 'user', id: 'a' },
    },
  ]);
  await store.reset();
  assertEquals(await store.subjectsFor(doc('1'), 'viewer'), []);
  assertEquals(await store.session({ mode: 'minimize-latency' }).bookmark(), '0');
});
