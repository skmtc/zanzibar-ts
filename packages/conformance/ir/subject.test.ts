import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import { parseObject, parseSubject } from '#ir/subject.ts';

test('parseSubject: direct subject', () => {
  assertEquals(parseSubject('user:anne'), {
    ok: true,
    value: { kind: 'direct', type: 'user', id: 'anne' },
  });
});

test('parseSubject: userset subject', () => {
  assertEquals(parseSubject('group:eng#member'), {
    ok: true,
    value: { kind: 'userset', type: 'group', id: 'eng', relation: 'member' },
  });
});

test('parseSubject: typed wildcard', () => {
  assertEquals(parseSubject('user:*'), {
    ok: true,
    value: { kind: 'wildcard', type: 'user' },
  });
});

test('parseSubject: wildcard with relation is rejected', () => {
  assertEquals(parseSubject('user:*#member').ok, false);
});

test('parseSubject: rejects malformed (missing colon)', () => {
  assertEquals(parseSubject('useranne').ok, false);
});

test('parseSubject: rejects empty userset relation', () => {
  assertEquals(parseSubject('group:eng#').ok, false);
});

test('parseObject: plain object ref', () => {
  assertEquals(parseObject('document:1'), { ok: true, value: { type: 'document', id: '1' } });
});

test('parseObject: rejects wildcard as object', () => {
  assertEquals(parseObject('user:*').ok, false);
});

test('parseObject: rejects userset as object', () => {
  assertEquals(parseObject('group:eng#member').ok, false);
});
