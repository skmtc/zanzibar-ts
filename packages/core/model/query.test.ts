import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import { commonCoreFixtures } from '@zanzibar-ts/conformance/fixtures/common-core';
import { buildModel } from '#model/build.ts';
import { isAssignable, relationDef } from '#model/query.ts';

function modelOf(tag: string) {
  const fixture = commonCoreFixtures.find((f) => f.tag === tag);
  assert(fixture !== undefined);
  const stage = fixture.case.stages[0];
  assert(stage !== undefined && 'json' in stage.model);
  const built = buildModel(stage.model.json);
  assert(built.ok);
  return built.value;
}

test('isAssignable: true for a storable relation, false for purely computed', () => {
  const c5 = modelOf('C5');
  assertEquals(isAssignable(c5, 'document', 'viewer'), true); // this[user]
  assertEquals(isAssignable(c5, 'document', 'can_read'), false); // computed alias
});

test('isAssignable: false for an unknown type/relation (no throw)', () => {
  const c2 = modelOf('C2');
  assertEquals(isAssignable(c2, 'ghost', 'viewer'), false);
  assertEquals(isAssignable(c2, 'document', 'nope'), false);
});

test('relationDef: distinguishes type_not_found from relation_not_found', () => {
  const c2 = modelOf('C2');
  const badType = relationDef(c2, 'ghost', 'viewer');
  assert(!badType.ok && badType.error.category === 'type_not_found');
  const badRel = relationDef(c2, 'document', 'nope');
  assert(!badRel.ok && badRel.error.category === 'relation_not_found');
});
