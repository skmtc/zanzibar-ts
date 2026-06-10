// The driver contract suite (CHECKLIST §0.3/§1.x), parameterized over drivers. Every driver
// (reference, openfga, ours, spicedb) must pass it; each wires itself in via `runDriverContract`.

import { test } from 'vitest';
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import type { Driver } from '#driver/types.ts';
import type { ExpandTree } from '#ir/types.ts';
import type { OpenFgaJsonModel } from '#ir/openfga-model.ts';
import { expandTreesEqual } from '#normalize/expand.ts';

const MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: {
        viewer: { this: {} },
        editor: { this: {} },
        can_view: {
          union: {
            child: [
              { computedUserset: { relation: 'viewer' } },
              { computedUserset: { relation: 'editor' } },
            ],
          },
        },
      },
      metadata: {
        relations: {
          viewer: { directly_related_user_types: [{ type: 'user' }] },
          editor: { directly_related_user_types: [{ type: 'user' }] },
        },
      },
    },
  ],
};

/**
 * The engine-agnostic contract every driver must satisfy (check / listObjects / lifecycle).
 * Expand is split out (see `runExpandStructuralContract`) because expand tree shape is engine-
 * specific — OpenFGA's is shallow (Issues P2), so only structural-convention drivers run that part.
 */
export function runCoreContract(label: string, makeDriver: () => Driver): void {
  const loaded = async (): Promise<Driver> => {
    const driver = makeDriver();
    await driver.loadModel(MODEL);
    return driver;
  };

  test(`${label}: check on an unwritten tuple is false (not error)`, async () => {
    const d = await loaded();
    const r = await d.check({ object: 'document:1', relation: 'viewer', user: 'user:anne' });
    assert(r.ok);
    assertEquals(r.value, false);
  });

  test(`${label}: check after writing a direct tuple is true`, async () => {
    const d = await loaded();
    await d.writeTuples([{ object: 'document:1', relation: 'viewer', user: 'user:anne' }]);
    const r = await d.check({ object: 'document:1', relation: 'viewer', user: 'user:anne' });
    assert(r.ok);
    assertEquals(r.value, true);
  });

  test(`${label}: writeTuples is idempotent`, async () => {
    const d = await loaded();
    const tuple = { object: 'document:1', relation: 'viewer', user: 'user:anne' };
    await d.writeTuples([tuple]);
    await d.writeTuples([tuple]);
    const objects = await d.listObjects({
      user: 'user:anne',
      type: 'document',
      relation: 'viewer',
    });
    assert(objects.ok);
    assertEquals(objects.value, ['document:1']); // not duplicated
  });

  test(`${label}: listObjects returns a sorted set`, async () => {
    const d = await loaded();
    await d.writeTuples([
      { object: 'document:2', relation: 'viewer', user: 'user:anne' },
      { object: 'document:1', relation: 'viewer', user: 'user:anne' },
    ]);
    const r = await d.listObjects({ user: 'user:anne', type: 'document', relation: 'viewer' });
    assert(r.ok);
    assertEquals(r.value, ['document:1', 'document:2']);
  });

  test(`${label}: unresolvable relation surfaces as error, not a throw`, async () => {
    const d = await loaded();
    const r = await d.check({ object: 'document:1', relation: 'nope', user: 'user:anne' });
    assert(!r.ok);
  });

  test(`${label}: reset clears case state`, async () => {
    const d = await loaded();
    await d.writeTuples([{ object: 'document:1', relation: 'viewer', user: 'user:anne' }]);
    await d.reset();
    await d.loadModel(MODEL);
    const r = await d.check({ object: 'document:1', relation: 'viewer', user: 'user:anne' });
    assert(r.ok);
    assertEquals(r.value, false);
  });

  test(`${label}: stages are additive within a case`, async () => {
    const d = await loaded();
    await d.writeTuples([{ object: 'document:1', relation: 'viewer', user: 'user:anne' }]); // stage 1
    await d.writeTuples([{ object: 'document:1', relation: 'editor', user: 'user:bob' }]); // stage 2
    const stillThere = await d.check({
      object: 'document:1',
      relation: 'viewer',
      user: 'user:anne',
    });
    const viaEditor = await d.check({
      object: 'document:1',
      relation: 'can_view',
      user: 'user:bob',
    });
    assert(stillThere.ok && stillThere.value);
    assert(viaEditor.ok && viaEditor.value);
  });
}

/**
 * The structural-expand contract. Expand trees are SHALLOW (OpenFGA-shaped): computed usersets are
 * pointer leaves, not recursed. Ours, the reference, AND OpenFGA all satisfy it (post-reconciliation).
 */
export function runExpandStructuralContract(label: string, makeDriver: () => Driver): void {
  test(`${label}: expand of a union is the shallow canonical tree`, async () => {
    const d = makeDriver();
    await d.loadModel(MODEL);
    await d.writeTuples([
      { object: 'document:1', relation: 'viewer', user: 'user:anne' },
      { object: 'document:1', relation: 'editor', user: 'user:bob' },
    ]);
    const r = await d.expand({ object: 'document:1', relation: 'can_view' });
    assert(r.ok);
    // can_view = viewer ∪ editor (both computed) → shallow: pointer leaves, NOT expanded members.
    const expected: ExpandTree = {
      kind: 'union',
      children: [
        { kind: 'leaf-computed', userset: 'document:1#viewer' },
        { kind: 'leaf-computed', userset: 'document:1#editor' },
      ],
    };
    assert(expandTreesEqual(r.value, expected), `expand tree mismatch: ${JSON.stringify(r.value)}`);
  });
}
