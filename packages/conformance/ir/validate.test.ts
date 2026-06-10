import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, TestSuite } from '#ir/types.ts';
import { validateSuite } from '#ir/validate.ts';

// C2 — document.viewer: [user] (storable/assignable).
const c2Model: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
  ],
};

// C5 — document.writer: [user]; document.viewer: writer (purely computed, no DRUT).
const c5Model: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { writer: { this: {} }, viewer: { computedUserset: { relation: 'writer' } } },
      metadata: { relations: { writer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
  ],
};

function suite(...tests: TestSuite['tests']): TestSuite {
  return { tests };
}

test('valid C2 case passes', () => {
  const result = validateSuite(
    suite({
      name: 'c2',
      stages: [
        {
          model: { json: c2Model },
          tuples: [{ object: 'document:1', relation: 'viewer', user: 'user:anne' }],
          checkAssertions: [
            {
              tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
              expectation: 'true',
            },
          ],
        },
      ],
    }),
  );
  assertEquals(result.ok, true);
});

test('rejects tuple referencing an undefined relation', () => {
  const result = validateSuite(
    suite({
      name: 'dangling-rel',
      stages: [
        {
          model: { json: c2Model },
          tuples: [{ object: 'document:1', relation: 'editor', user: 'user:anne' }],
        },
      ],
    }),
  );
  assert(!result.ok);
  assert(result.errors.some((e) => e.message.includes('editor')));
});

test('rejects tuple subject of an undefined type', () => {
  const result = validateSuite(
    suite({
      name: 'dangling-type',
      stages: [
        {
          model: { json: c2Model },
          tuples: [{ object: 'document:1', relation: 'viewer', user: 'svc:bot' }],
        },
      ],
    }),
  );
  assert(!result.ok);
  assert(result.errors.some((e) => e.message.includes('svc')));
});

test('rejects writing a tuple to a purely-computed relation', () => {
  const result = validateSuite(
    suite({
      name: 'write-to-computed',
      stages: [
        {
          model: { json: c5Model },
          tuples: [{ object: 'document:1', relation: 'viewer', user: 'user:anne' }],
        },
      ],
    }),
  );
  assert(!result.ok);
  assert(result.errors.some((e) => e.message.includes('purely-computed')));
});

test('writing to the storable relation of a computed model is fine', () => {
  const result = validateSuite(
    suite({
      name: 'write-to-writer',
      stages: [
        {
          model: { json: c5Model },
          tuples: [{ object: 'document:1', relation: 'writer', user: 'user:anne' }],
          checkAssertions: [
            {
              tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
              expectation: 'true',
            },
          ],
        },
      ],
    }),
  );
  assertEquals(result.ok, true);
});

test('rejects duplicate case names', () => {
  const result = validateSuite(
    suite(
      { name: 'dup', stages: [{ model: { json: c2Model }, tuples: [] }] },
      { name: 'dup', stages: [{ model: { json: c2Model }, tuples: [] }] },
    ),
  );
  assert(!result.ok);
  assert(result.errors.some((e) => e.message.includes('duplicate')));
});

test('rejects an un-lowered DSL model', () => {
  const result = validateSuite(
    suite({
      name: 'dsl-not-lowered',
      stages: [{ model: { dsl: 'model\n  schema 1.1\ntype user' }, tuples: [] }],
    }),
  );
  assert(!result.ok);
  assert(result.errors.some((e) => e.message.includes('DSL')));
});

test('rejects unfenced model carrying conditions', () => {
  const conditioned: OpenFgaJsonModel = {
    ...c2Model,
    conditions: { in_region: { name: 'in_region', expression: 'region == "eu"' } },
  };
  const result = validateSuite(
    suite({
      name: 'conditions-unfenced',
      stages: [{ model: { json: conditioned }, tuples: [] }],
    }),
  );
  assert(!result.ok);
  assert(result.errors.some((e) => e.message.includes('conditions')));
});

test('round-trip: suite → JSON → suite is deep-equal', () => {
  const original = suite({
    name: 'roundtrip',
    scope: ['C2'],
    stages: [
      {
        model: { json: c2Model },
        tuples: [{ object: 'document:1', relation: 'viewer', user: 'user:anne' }],
      },
    ],
  });
  const roundTripped: TestSuite = JSON.parse(JSON.stringify(original));
  assertEquals(roundTripped, original);
  assertEquals(validateSuite(roundTripped).ok, true);
});
