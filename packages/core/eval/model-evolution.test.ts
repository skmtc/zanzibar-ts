// Read-time type-restriction enforcement (CHECKLIST §8.8 Part B). A model can EVOLVE: a new version
// narrows a relation's `assignableTypes` while tuples written under the old version persist. OpenFGA then
// IGNORES the now-orphaned tuple ("prior type restrictions ignored"). These tests inject an orphaned tuple
// straight into the store (bypassing write-time validation, which is exactly the model-evolution situation)
// and assert `this` resolution filters it against the CURRENT `assignableTypes`.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, OpenFgaRelationReference } from '@zanzibar-ts/model/openfga-model';
import type { ObjectRef, Subject } from '#tuple/types.ts';
import { buildModel } from '#model/build.ts';
import { MemoryStore } from '#store/memory.ts';
import { check } from '#eval/check.ts';
import { listObjects } from '#eval/list-objects.ts';
import { DEFAULT_MAX_DEPTH, DEFAULT_MAX_STEPS, type EvalCtx } from '#eval/context.ts';

const DOC1: ObjectRef = { type: 'document', id: '1' };

/** A `document.viewer: [<assignable>]` model (direct), with `user`, `employee`, `group` types present. */
function viewerModel(assignable: readonly OpenFgaRelationReference[]): OpenFgaJsonModel {
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      { type: 'employee' },
      {
        type: 'group',
        relations: { member: { this: {} } },
        metadata: { relations: { member: { directly_related_user_types: [{ type: 'user' }] } } },
      },
      {
        type: 'document',
        relations: { viewer: { this: {} } },
        metadata: { relations: { viewer: { directly_related_user_types: assignable } } },
      },
    ],
  };
}

async function ctxWith(
  json: OpenFgaJsonModel,
  stored: readonly { relation: string; subject: Subject; object?: ObjectRef }[],
): Promise<EvalCtx> {
  const built = buildModel(json);
  assert(built.ok, built.ok ? '' : built.error.message);
  const store = new MemoryStore();
  await store.write(
    stored.map((s) => ({ object: s.object ?? DOC1, relation: s.relation, subject: s.subject })),
  );
  return { model: built.value, store, maxDepth: DEFAULT_MAX_DEPTH, maxSteps: DEFAULT_MAX_STEPS };
}

test('model evolution: an orphaned DIRECT tuple is ignored (viewer narrowed [user]→[employee])', async () => {
  const ctx = await ctxWith(viewerModel([{ type: 'employee' }]), [
    { relation: 'viewer', subject: { kind: 'direct', type: 'user', id: 'x' } }, // orphaned
    { relation: 'viewer', subject: { kind: 'direct', type: 'employee', id: 'e' } }, // still valid
  ]);
  assertEquals(
    await check(ctx, {
      object: DOC1,
      relation: 'viewer',
      subject: { kind: 'direct', type: 'user', id: 'x' },
    }),
    false, // orphaned user tuple ignored — without the filter this would be TRUE (falsification anchor)
  );
  assertEquals(
    await check(ctx, {
      object: DOC1,
      relation: 'viewer',
      subject: { kind: 'direct', type: 'employee', id: 'e' },
    }),
    true,
  );
  assertEquals(
    await listObjects(ctx, {
      subject: { kind: 'direct', type: 'user', id: 'x' },
      type: 'document',
      relation: 'viewer',
    }),
    [],
  );
});

test('model evolution: an orphaned WILDCARD tuple is ignored (viewer narrowed [user:*]→[user])', async () => {
  const ctx = await ctxWith(viewerModel([{ type: 'user' }]), [
    { relation: 'viewer', subject: { kind: 'wildcard', type: 'user' } }, // orphaned (wildcard no longer allowed)
  ]);
  assertEquals(
    await check(ctx, {
      object: DOC1,
      relation: 'viewer',
      subject: { kind: 'direct', type: 'user', id: 'anne' },
    }),
    false, // the public-wildcard grant is gone
  );
});

test('model evolution: a still-valid WILDCARD grants (control)', async () => {
  const ctx = await ctxWith(viewerModel([{ type: 'user', wildcard: {} }]), [
    { relation: 'viewer', subject: { kind: 'wildcard', type: 'user' } },
  ]);
  assertEquals(
    await check(ctx, {
      object: DOC1,
      relation: 'viewer',
      subject: { kind: 'direct', type: 'user', id: 'anne' },
    }),
    true,
  );
});

test('model evolution: an orphaned USERSET tuple is ignored (group#member no longer assignable)', async () => {
  // viewer: [user] only — a stored group#member userset subject is orphaned.
  const ctx = await ctxWith(viewerModel([{ type: 'user' }]), [
    {
      relation: 'viewer',
      subject: { kind: 'userset', type: 'group', id: 'g', relation: 'member' },
    }, // orphaned
    {
      relation: 'member',
      subject: { kind: 'direct', type: 'user', id: 'm' },
      object: { type: 'group', id: 'g' },
    },
  ]);
  assertEquals(
    await check(ctx, {
      object: DOC1,
      relation: 'viewer',
      subject: { kind: 'direct', type: 'user', id: 'm' },
    }),
    false, // the userset path is severed by the narrowed restriction
  );
});

test('model evolution: a still-valid USERSET grants (control)', async () => {
  const ctx = await ctxWith(
    viewerModel([{ type: 'user' }, { type: 'group', relation: 'member' }]),
    [
      {
        relation: 'viewer',
        subject: { kind: 'userset', type: 'group', id: 'g', relation: 'member' },
      },
      {
        relation: 'member',
        subject: { kind: 'direct', type: 'user', id: 'm' },
        object: { type: 'group', id: 'g' },
      },
    ],
  );
  assertEquals(
    await check(ctx, {
      object: DOC1,
      relation: 'viewer',
      subject: { kind: 'direct', type: 'user', id: 'm' },
    }),
    true,
  );
});
