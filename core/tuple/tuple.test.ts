import { assert, assertEquals } from '@std/assert';
import fc from 'fast-check';
import type { Subject, Tuple } from '@/tuple/types.ts';
import {
  parseSubject,
  parseTuple,
  serializeSubject,
  serializeTuple,
  subjectsEqual,
  tuplesEqual,
} from '@/tuple/tuple.ts';

Deno.test('parse direct subject tuple: document:1#viewer@user:anne', () => {
  const r = parseTuple('document:1#viewer@user:anne');
  assert(r.ok);
  assertEquals(r.value, {
    object: { type: 'document', id: '1' },
    relation: 'viewer',
    subject: { kind: 'direct', type: 'user', id: 'anne' },
  });
});

Deno.test('parse userset subject tuple: document:1#viewer@group:eng#member', () => {
  const r = parseTuple('document:1#viewer@group:eng#member');
  assert(r.ok);
  assertEquals(r.value, {
    object: { type: 'document', id: '1' },
    relation: 'viewer',
    subject: { kind: 'userset', type: 'group', id: 'eng', relation: 'member' },
  });
});

Deno.test('parse wildcard subject: document:1#viewer@user:*', () => {
  const r = parseTuple('document:1#viewer@user:*');
  assert(r.ok);
  assertEquals(r.value.subject, { kind: 'wildcard', type: 'user' });
});

Deno.test('equality is structural (same fields ⇒ equal; different ⇒ unequal)', () => {
  const a: Subject = { kind: 'userset', type: 'group', id: 'eng', relation: 'member' };
  const b: Subject = { kind: 'userset', type: 'group', id: 'eng', relation: 'member' };
  const c: Subject = { kind: 'userset', type: 'group', id: 'eng', relation: 'owner' };
  assert(subjectsEqual(a, b));
  assert(!subjectsEqual(a, c));

  const t1 = parseTuple('document:1#viewer@user:anne');
  const t2 = parseTuple('document:1#viewer@user:anne');
  const t3 = parseTuple('document:2#viewer@user:anne');
  assert(t1.ok && t2.ok && t3.ok);
  assert(tuplesEqual(t1.value, t2.value));
  assert(!tuplesEqual(t1.value, t3.value));
});

Deno.test('reject malformed: missing "@"', () => {
  const r = parseTuple('document:1#viewer');
  assert(!r.ok);
});

Deno.test('reject malformed: missing "#" before relation', () => {
  const r = parseTuple('document:1@user:anne');
  assert(!r.ok);
});

Deno.test('reject malformed: empty object id', () => {
  const r = parseTuple('document:#viewer@user:anne');
  assert(!r.ok);
});

Deno.test('reject malformed subject: empty id', () => {
  const r = parseSubject('user:');
  assert(!r.ok);
});

Deno.test('reject malformed subject: no colon', () => {
  const r = parseSubject('useranne');
  assert(!r.ok);
});

Deno.test('reject malformed subject: wildcard carrying a relation', () => {
  assert(!parseSubject('user:*#member').ok);
});

Deno.test('reject malformed subject: empty userset relation', () => {
  assert(!parseSubject('group:eng#').ok);
});

Deno.test('reject malformed subject: direct id containing a colon', () => {
  assert(!parseSubject('user:a:b').ok);
});

Deno.test('reject malformed object: wildcard id', () => {
  const r = parseTuple('document:*#viewer@user:anne');
  assert(!r.ok);
});

Deno.test('serializeSubject round-trips wildcard and userset forms', () => {
  assertEquals(serializeSubject({ kind: 'wildcard', type: 'user' }), 'user:*');
  assertEquals(
    serializeSubject({ kind: 'userset', type: 'group', id: 'eng', relation: 'member' }),
    'group:eng#member',
  );
});

// --- round-trip property: serialize ∘ parse == identity over random valid tuples ----------------

const ident = fc.stringMatching(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,11}$/);

const arbSubject: fc.Arbitrary<Subject> = fc.oneof(
  fc.record({
    kind: fc.constant<'direct'>('direct'),
    type: ident,
    id: ident,
  }),
  fc.record({
    kind: fc.constant<'userset'>('userset'),
    type: ident,
    id: ident,
    relation: ident,
  }),
  fc.record({
    kind: fc.constant<'wildcard'>('wildcard'),
    type: ident,
  }),
);

const arbTuple: fc.Arbitrary<Tuple> = fc.record({
  object: fc.record({ type: ident, id: ident }),
  relation: ident,
  subject: arbSubject,
});

Deno.test('property: parseTuple ∘ serializeTuple == identity (random valid tuples)', () => {
  fc.assert(
    fc.property(arbTuple, (tuple) => {
      const wire = serializeTuple(tuple);
      const back = parseTuple(wire);
      assert(back.ok, `failed to parse "${wire}"`);
      assert(tuplesEqual(back.value, tuple));
    }),
    { numRuns: 1000 },
  );
});

Deno.test('property: parseSubject ∘ serializeSubject == identity (random valid subjects)', () => {
  fc.assert(
    fc.property(arbSubject, (subject) => {
      const back = parseSubject(serializeSubject(subject));
      assert(back.ok);
      assert(subjectsEqual(back.value, subject));
    }),
    { numRuns: 1000 },
  );
});
