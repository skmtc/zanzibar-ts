// The storage contract suite (CHECKLIST §3.3), parameterized over a `TupleStore` factory. The
// in-memory store passes it now; the future D1 store must pass it UNCHANGED — that is the point of
// pinning the contract here rather than testing the impl directly.

import { assert, assertEquals } from '@std/assert';
import type { ObjectRef, Subject, Tuple } from '@/tuple/types.ts';
import { serializeObjectRef, subjectsEqual } from '@/tuple/tuple.ts';
import type { TupleStore } from '@/store/types.ts';

const doc = (id: string): ObjectRef => ({ type: 'document', id });
const user = (id: string): Subject => ({ kind: 'direct', type: 'user', id });
const tuple = (object: ObjectRef, relation: string, subject: Subject): Tuple => ({
  object,
  relation,
  subject,
});

const hasSubject = (subjects: readonly Subject[], s: Subject): boolean =>
  subjects.some((x) => subjectsEqual(x, s));

export function runStoreContract(label: string, makeStore: () => TupleStore): void {
  Deno.test(`${label}: write then read a tuple`, async () => {
    const store = makeStore();
    await store.write([tuple(doc('1'), 'viewer', user('anne'))]);
    const subjects = await store.subjectsFor(doc('1'), 'viewer');
    assert(hasSubject(subjects, user('anne')));
  });

  Deno.test(`${label}: idempotent write (no duplicate)`, async () => {
    const store = makeStore();
    const t = tuple(doc('1'), 'viewer', user('anne'));
    await store.write([t]);
    await store.write([t]);
    const subjects = await store.subjectsFor(doc('1'), 'viewer');
    assertEquals(subjects.length, 1);
  });

  Deno.test(`${label}: delete a tuple; subsequent read absent`, async () => {
    const store = makeStore();
    const t = tuple(doc('1'), 'viewer', user('anne'));
    await store.write([t]);
    await store.delete([t]);
    const subjects = await store.subjectsFor(doc('1'), 'viewer');
    assert(!hasSubject(subjects, user('anne')));
  });

  Deno.test(`${label}: query by object#relation returns all matching subjects`, async () => {
    const store = makeStore();
    await store.write([
      tuple(doc('1'), 'viewer', user('anne')),
      tuple(doc('1'), 'viewer', user('bob')),
      tuple(doc('1'), 'editor', user('carol')), // different relation — excluded
    ]);
    const subjects = await store.subjectsFor(doc('1'), 'viewer');
    assertEquals(subjects.length, 2);
    assert(hasSubject(subjects, user('anne')) && hasSubject(subjects, user('bob')));
  });

  Deno.test(`${label}: query by subject returns all matching object#relation`, async () => {
    const store = makeStore();
    await store.write([
      tuple(doc('1'), 'viewer', user('anne')),
      tuple(doc('2'), 'editor', user('anne')),
      tuple(doc('3'), 'viewer', user('bob')), // different subject — excluded
    ]);
    const coords = await store.objectRelationsFor(user('anne'));
    assertEquals(coords.length, 2);
    const keys = coords.map((c) => `${serializeObjectRef(c.object)}#${c.relation}`).sort();
    assertEquals(keys, ['document:1#viewer', 'document:2#editor'].sort());
  });

  Deno.test(`${label}: objectsOfType returns objects of that type only`, async () => {
    const store = makeStore();
    await store.write([
      tuple(doc('1'), 'viewer', user('anne')),
      tuple(doc('2'), 'viewer', user('anne')),
      tuple({ type: 'folder', id: 'x' }, 'viewer', user('anne')),
    ]);
    const objects = await store.objectsOfType('document');
    assertEquals(objects.map(serializeObjectRef).sort(), ['document:1', 'document:2']);
  });

  Deno.test(`${label}: directSubjectsOfType returns DIRECT subjects of that type only`, async () => {
    const store = makeStore();
    const userset: Subject = { kind: 'userset', type: 'group', id: 'eng', relation: 'member' };
    await store.write([
      tuple(doc('1'), 'viewer', user('anne')),
      tuple(doc('2'), 'viewer', user('bob')),
      tuple(doc('3'), 'viewer', userset), // a userset subject — excluded (not direct)
      tuple(doc('4'), 'viewer', { kind: 'direct', type: 'group', id: 'eng' }), // different type — excluded
    ]);
    const users = await store.directSubjectsOfType('user');
    assertEquals(users.length, 2);
    assert(hasSubject(users, user('anne')) && hasSubject(users, user('bob')));
    // retraction: deleting bob's only tuple drops him from the candidate set (§9.1a-style)
    await store.delete([tuple(doc('2'), 'viewer', user('bob'))]);
    const after = await store.directSubjectsOfType('user');
    assertEquals(after.length, 1);
    assert(hasSubject(after, user('anne')) && !hasSubject(after, user('bob')));
  });

  Deno.test(`${label}: reset clears all state`, async () => {
    const store = makeStore();
    await store.write([tuple(doc('1'), 'viewer', user('anne'))]);
    await store.reset();
    const subjects = await store.subjectsFor(doc('1'), 'viewer');
    assertEquals(subjects.length, 0);
  });
}
