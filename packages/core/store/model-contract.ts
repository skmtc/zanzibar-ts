// The model-storage contract suite (CHECKLIST §12.1), parameterized over a `ModelStore` factory — the same
// discipline as `runStoreContract`: the in-memory store passes it now; the D1 store (§12.3) must pass it
// UNCHANGED. Pins the versioning semantics (each put is a new immutable version, newest-first listing, pinned
// get vs latest) independent of the backend.

import { test } from 'vitest';
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import type { ModelStore } from '#store/model-types.ts';

/** A minimal but distinct valid model, parameterized by the relation name so versions differ observably. */
function modelWith(relation: string): OpenFgaJsonModel {
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations: { [relation]: { this: {} } },
        metadata: {
          relations: { [relation]: { directly_related_user_types: [{ type: 'user' }] } },
        },
      },
    ],
  };
}

export function runModelStoreContract(label: string, makeStore: () => ModelStore): void {
  test(`${label}: put then get returns the model`, async () => {
    const store = makeStore();
    const model = modelWith('viewer');
    const id = await store.put(model);
    assertEquals(await store.get(id), model);
  });

  test(`${label}: get of an unknown id is undefined`, async () => {
    const store = makeStore();
    assertEquals(await store.get('000000000000'), undefined);
  });

  test(`${label}: each put is a new version — identical models get distinct ids`, async () => {
    const store = makeStore();
    const model = modelWith('viewer');
    const id1 = await store.put(model);
    const id2 = await store.put(model);
    assert(id1 !== id2, 'a re-put of the same model is a new immutable version');
    assertEquals(await store.get(id1), model);
    assertEquals(await store.get(id2), model);
  });

  test(`${label}: latest is the newest version (undefined when empty)`, async () => {
    const store = makeStore();
    assertEquals(await store.latest(), undefined);
    const id1 = await store.put(modelWith('viewer'));
    const editor = modelWith('editor');
    const id2 = await store.put(editor);
    const latest = await store.latest();
    assertEquals(latest, { id: id2, model: editor });
    assert(latest?.id !== id1);
  });

  test(`${label}: list returns ids newest-first`, async () => {
    const store = makeStore();
    const id1 = await store.put(modelWith('a'));
    const id2 = await store.put(modelWith('b'));
    const id3 = await store.put(modelWith('c'));
    assertEquals(await store.list(), [id3, id2, id1]);
  });

  test(`${label}: reset clears all versions`, async () => {
    const store = makeStore();
    await store.put(modelWith('viewer'));
    await store.reset();
    assertEquals(await store.latest(), undefined);
    assertEquals(await store.list(), []);
  });
}
