// D1Store passes the storage contract (CHECKLIST §3.3) — the WHOLE point of pinning the contract: the same
// parameterized suite that the in-memory store passes must pass D1Store UNCHANGED, proving the evaluator can
// run on D1 without code changes. Backed by the node:sqlite D1 shim so it runs offline (no Workers deploy).
// Plus a couple of D1-specific checks (idempotent wildcard writes — the empty-string-sentinel / SQLite-NULL
// subtlety — and userset subjects round-tripping through the column encoding).

import { assertEquals } from '@std/assert';
import type { ObjectRef, Subject } from '@/tuple/types.ts';
import { runStoreContract } from '@/store/contract.ts';
import { D1Store } from '@/store/d1.ts';
import { makeSqliteD1 } from '@/store/d1-sqlite.ts';

runStoreContract('D1Store', () => new D1Store(makeSqliteD1()));

const doc = (id: string): ObjectRef => ({ type: 'document', id });

Deno.test('D1Store: a wildcard write is idempotent (empty-string sentinels, not NULL)', async () => {
  const store = new D1Store(makeSqliteD1());
  const wildcard: Subject = { kind: 'wildcard', type: 'user' };
  await store.write([{ object: doc('1'), relation: 'viewer', subject: wildcard }]);
  await store.write([{ object: doc('1'), relation: 'viewer', subject: wildcard }]);
  const subjects = await store.subjectsFor(doc('1'), 'viewer');
  assertEquals(subjects.length, 1, 'a repeated wildcard write must NOT duplicate (NULLs would)');
  assertEquals(subjects[0], wildcard);
});

Deno.test('D1Store: userset + wildcard subjects round-trip through the column encoding', async () => {
  const store = new D1Store(makeSqliteD1());
  const userset: Subject = { kind: 'userset', type: 'group', id: 'eng', relation: 'member' };
  const wildcard: Subject = { kind: 'wildcard', type: 'user' };
  const direct: Subject = { kind: 'direct', type: 'user', id: 'anne' };
  await store.write([
    { object: doc('1'), relation: 'viewer', subject: userset },
    { object: doc('1'), relation: 'viewer', subject: wildcard },
    { object: doc('1'), relation: 'viewer', subject: direct },
  ]);
  const got = await store.subjectsFor(doc('1'), 'viewer');
  assertEquals(got.length, 3);
  // reverse index round-trips each kind too
  for (const s of [userset, wildcard, direct]) {
    const coords = await store.objectRelationsFor(s);
    assertEquals(coords.length, 1, `reverse index for ${s.kind}`);
    assertEquals(coords[0]?.object, doc('1'));
    assertEquals(coords[0]?.relation, 'viewer');
  }
});
