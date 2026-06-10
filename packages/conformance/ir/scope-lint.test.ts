import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, TestCase, TestSuite } from '#ir/types.ts';
import { lintScope } from '#ir/scope-lint.ts';
import { commonCoreFixtures } from '#fixtures/common-core.ts';

function suite(...tests: TestCase[]): TestSuite {
  return { tests };
}

function caseOf(name: string, model: OpenFgaJsonModel, fenced?: TestCase['fenced']): TestCase {
  const base: TestCase = { name, stages: [{ model: { json: model }, tuples: [] }] };
  return fenced === undefined ? base : { ...base, fenced };
}

// a: b ; b: a — a computed-userset cycle (excluded).
const cyclic: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: {
        a: { computedUserset: { relation: 'b' } },
        b: { computedUserset: { relation: 'a' } },
      },
    },
  ],
};

// viewer: [user:*] but not banned — wildcard × exclusion (excluded).
const wildcardExclusion: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: {
        banned: { this: {} },
        viewer: {
          difference: { base: { this: {} }, subtract: { computedUserset: { relation: 'banned' } } },
        },
      },
      metadata: {
        relations: {
          banned: { directly_related_user_types: [{ type: 'user' }] },
          viewer: { directly_related_user_types: [{ type: 'user', wildcard: {} }] },
        },
      },
    },
  ],
};

// viewer: [user] or viewer from parent — legal TTU recursion (folder hierarchy), NOT a cycle.
const folderRecursion: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        viewer: {
          union: {
            child: [
              { this: {} },
              {
                tupleToUserset: {
                  tupleset: { relation: 'parent' },
                  computedUserset: { relation: 'viewer' },
                },
              },
            ],
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'document' }] },
          viewer: { directly_related_user_types: [{ type: 'user' }] },
        },
      },
    },
  ],
};

test('unfenced cyclic model is rejected', () => {
  const result = lintScope(suite(caseOf('cyclic', cyclic)));
  assert(!result.ok);
  assert(result.errors.some((e) => e.message.includes('cycle')));
});

test('cyclic model fenced as cycle passes', () => {
  assertEquals(lintScope(suite(caseOf('cyclic', cyclic, 'cycle'))).ok, true);
});

test('unfenced wildcard×exclusion model is rejected', () => {
  const result = lintScope(suite(caseOf('wx', wildcardExclusion)));
  assert(!result.ok);
  assert(result.errors.some((e) => e.message.includes('wildcard-exclusion')));
});

test('wildcard×exclusion fenced appropriately passes', () => {
  assertEquals(lintScope(suite(caseOf('wx', wildcardExclusion, 'wildcard-exclusion'))).ok, true);
});

test('legal TTU recursion is NOT flagged as a cycle', () => {
  assertEquals(lintScope(suite(caseOf('folder', folderRecursion))).ok, true);
});

test('all C1–C8 fixtures pass the scope linter unfenced', () => {
  const result = lintScope({ tests: commonCoreFixtures.map((f) => f.case) });
  assertEquals(result, { ok: true });
});
