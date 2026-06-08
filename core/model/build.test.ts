import { assert, assertEquals } from '@std/assert';
import { commonCoreFixtures } from '@zts/conformance/fixtures/common-core';
import type { OpenFgaJsonModel } from '@zts/model/openfga-model';
import { buildModel } from '@/model/build.ts';
import { relationDef } from '@/model/query.ts';

// `as` is permitted in tests; the fixture stages carry `{ json }` for the common core.
function modelOf(tag: string): OpenFgaJsonModel {
  const fixture = commonCoreFixtures.find((f) => f.tag === tag);
  assert(fixture !== undefined, `missing fixture ${tag}`);
  const stage = fixture.case.stages[0];
  assert(stage !== undefined && 'json' in stage.model);
  return stage.model.json;
}

Deno.test('C1–C8 JSON models all build without error', () => {
  for (const { tag } of commonCoreFixtures) {
    const r = buildModel(modelOf(tag));
    assert(r.ok, `${tag} failed to build: ${r.ok ? '' : r.error.message}`);
  }
});

Deno.test('C2 direct relation normalizes to one assignable type + this rewrite', () => {
  const r = buildModel(modelOf('C2'));
  assert(r.ok);
  const def = relationDef(r.value, 'document', 'viewer');
  assert(def.ok);
  assertEquals(def.value.assignableTypes, [{ kind: 'type', type: 'user' }]);
  assertEquals(def.value.rewrite, { kind: 'this' });
});

Deno.test('C4 userset subject normalizes to a userset restriction', () => {
  const r = buildModel(modelOf('C4'));
  assert(r.ok);
  const def = relationDef(r.value, 'document', 'viewer');
  assert(def.ok);
  assertEquals(def.value.assignableTypes, [{ kind: 'userset', type: 'group', relation: 'member' }]);
});

Deno.test('C5 purely-computed relation has empty assignableTypes (no tuple writes)', () => {
  const r = buildModel(modelOf('C5'));
  assert(r.ok);
  const canRead = relationDef(r.value, 'document', 'can_read');
  assert(canRead.ok);
  assertEquals(canRead.value.assignableTypes, []);
  assertEquals(canRead.value.rewrite, { kind: 'computed', relation: 'viewer' });
});

Deno.test('C6 blended relation has non-empty assignableTypes AND a this in the rewrite', () => {
  const r = buildModel(modelOf('C6'));
  assert(r.ok);
  const viewer = relationDef(r.value, 'document', 'viewer');
  assert(viewer.ok);
  assert(viewer.value.assignableTypes.length > 0);
  assertEquals(viewer.value.rewrite, {
    kind: 'union',
    children: [{ kind: 'this' }, { kind: 'computed', relation: 'editor' }],
  });
});

Deno.test('C8 exclusion normalizes to base/subtract', () => {
  const r = buildModel(modelOf('C8'));
  assert(r.ok);
  const def = relationDef(r.value, 'document', 'can_edit');
  assert(def.ok);
  assertEquals(def.value.rewrite, {
    kind: 'exclusion',
    base: { kind: 'computed', relation: 'editor' },
    subtract: { kind: 'computed', relation: 'banned' },
  });
});

Deno.test('dangling computed-userset ref is flagged at load', () => {
  const json: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      { type: 'document', relations: { can_read: { computedUserset: { relation: 'nope' } } } },
    ],
  };
  const r = buildModel(json);
  assert(!r.ok);
  assertEquals(r.error.category, 'relation_not_found');
});

Deno.test('dangling type restriction is flagged at load', () => {
  const json: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      {
        type: 'document',
        relations: { viewer: { this: {} } },
        metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'ghost' }] } } },
      },
    ],
  };
  const r = buildModel(json);
  assert(!r.ok);
  assertEquals(r.error.category, 'type_not_found');
});

Deno.test('invariant: this without assignable types is a validation error', () => {
  const json: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [{ type: 'document', relations: { viewer: { this: {} } } }],
  };
  const r = buildModel(json);
  assert(!r.ok);
  assertEquals(r.error.category, 'validation');
});

Deno.test('invariant: assignable types without a this is a validation error', () => {
  const json: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations: { viewer: { computedUserset: { relation: 'viewer' } } },
        metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
      },
    ],
  };
  const r = buildModel(json);
  assert(!r.ok);
  assertEquals(r.error.category, 'validation');
});

// §9.20 (fuzz-found, regression): an unbounded-depth rewrite tree once stack-overflowed the recursive
// lowering pass (a DoS at model load). buildModel now rejects over-deep models with a `validation` error
// instead of crashing. Built ITERATIVELY so the test itself can't overflow constructing the input.
function nestedUnion(depth: number): OpenFgaJsonModel {
  let rewrite: unknown = { this: {} };
  for (let i = 0; i < depth; i++) rewrite = { union: { child: [rewrite, { this: {} }] } };
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'doc',
        // deno-lint-ignore no-explicit-any -- intentionally a deeply-nested rewrite for the overflow guard
        relations: { x: rewrite as any },
        metadata: { relations: { x: { directly_related_user_types: [{ type: 'user' }] } } },
      },
    ],
  };
}

Deno.test('§9.20 buildModel REJECTS a pathologically-deep rewrite (no stack overflow)', () => {
  const r = buildModel(nestedUnion(100_000)); // far beyond the stack; must not throw/RangeError
  assert(!r.ok, 'a 100k-deep rewrite must be rejected, not built');
  assertEquals(r.error.category, 'validation');
});

Deno.test('§9.20 buildModel still ACCEPTS a reasonably-nested rewrite (the cap is generous)', () => {
  const r = buildModel(nestedUnion(50)); // realistic models nest <10 deep; 50 is well within the cap
  assert(r.ok, '50-deep nesting is well within the limit and must build');
});

// --- §15 conditions / caveats (model layer) -----------------------------------------------------------

const conditioned: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: {
        relations: {
          viewer: { directly_related_user_types: [{ type: 'user', condition: 'x_less_than' }] },
        },
      },
    },
  ],
  conditions: {
    x_less_than: {
      name: 'x_less_than',
      expression: 'x < 100',
      parameters: { x: { type_name: 'TYPE_NAME_INT' } },
    },
  },
};

Deno.test('§15 conditioned model builds; restriction carries the condition; conditions are lowered', () => {
  const r = buildModel(conditioned);
  assert(r.ok, r.ok ? '' : r.error.message);
  const def = relationDef(r.value, 'document', 'viewer');
  assert(def.ok);
  assertEquals(def.value.assignableTypes, [{
    kind: 'type',
    type: 'user',
    condition: 'x_less_than',
  }]);
  const cond = r.value.conditions.get('x_less_than');
  assert(cond !== undefined);
  assertEquals(cond.expression, 'x < 100');
  assertEquals([...cond.parameters], [['x', 'int']]); // TYPE_NAME_INT -> the in-scope CelType
});

Deno.test('§15 an unconditioned model has an empty conditions map (caveats are additive)', () => {
  const r = buildModel(modelOf('C2'));
  assert(r.ok);
  assertEquals(r.value.conditions.size, 0);
});

Deno.test('§15 a relation `with` an undeclared condition is rejected (validation)', () => {
  const r = buildModel({ ...conditioned, conditions: {} });
  assert(!r.ok);
  assertEquals(r.error.category, 'validation');
});

Deno.test('§15 a condition with an out-of-scope CEL param type is rejected (unsupported, fail-closed)', () => {
  const r = buildModel({
    ...conditioned,
    conditions: {
      x_less_than: {
        name: 'x_less_than',
        expression: 'x.in_cidr("0.0.0.0/0")',
        parameters: { x: { type_name: 'TYPE_NAME_IPADDRESS' } }, // out of the in-scope subset
      },
    },
  });
  assert(!r.ok);
  assertEquals(r.error.category, 'unsupported');
});
