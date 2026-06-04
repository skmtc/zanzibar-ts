import { assertEquals } from '@std/assert';
import { parseObject, parseSubject } from '@/ir/subject.ts';

Deno.test('parseSubject: direct subject', () => {
  assertEquals(parseSubject('user:anne'), {
    ok: true,
    value: { kind: 'direct', type: 'user', id: 'anne' },
  });
});

Deno.test('parseSubject: userset subject', () => {
  assertEquals(parseSubject('group:eng#member'), {
    ok: true,
    value: { kind: 'userset', type: 'group', id: 'eng', relation: 'member' },
  });
});

Deno.test('parseSubject: typed wildcard', () => {
  assertEquals(parseSubject('user:*'), {
    ok: true,
    value: { kind: 'wildcard', type: 'user' },
  });
});

Deno.test('parseSubject: wildcard with relation is rejected', () => {
  assertEquals(parseSubject('user:*#member').ok, false);
});

Deno.test('parseSubject: rejects malformed (missing colon)', () => {
  assertEquals(parseSubject('useranne').ok, false);
});

Deno.test('parseSubject: rejects empty userset relation', () => {
  assertEquals(parseSubject('group:eng#').ok, false);
});

Deno.test('parseObject: plain object ref', () => {
  assertEquals(parseObject('document:1'), { ok: true, value: { type: 'document', id: '1' } });
});

Deno.test('parseObject: rejects wildcard as object', () => {
  assertEquals(parseObject('user:*').ok, false);
});

Deno.test('parseObject: rejects userset as object', () => {
  assertEquals(parseObject('group:eng#member').ok, false);
});
