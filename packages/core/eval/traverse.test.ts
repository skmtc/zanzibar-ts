// Traversal mechanics in isolation (CHECKLIST §3.5): cycle fencing, depth cap (off-by-one boundary),
// and memoization (proven via a store-access counter on a diamond graph). Fan-out parity too.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@zanzibar-ts/model/openfga-model';
import type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';
import { serializeObjectRef } from '#tuple/tuple.ts';
import { MemoryStore } from '#store/memory.ts';
import type { ObjectRelation, TupleStore } from '#store/types.ts';
import { buildModel } from '#model/build.ts';
import { createEngine, type TupleInput } from '#engine.ts';

const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });
const THIS: OpenFgaUserset = { this: {} };
const userMeta = { directly_related_user_types: [{ type: 'user' }] };

/** Wraps a store to count `subjectsFor(object#relation)` accesses — the memo hit/miss probe. */
class CountingStore implements TupleStore {
  readonly inner = new MemoryStore();
  readonly counts = new Map<string, number>();

  write(tuples: readonly Tuple[]): Promise<void> {
    return this.inner.write(tuples);
  }
  delete(tuples: readonly Tuple[]): Promise<void> {
    return this.inner.delete(tuples);
  }
  subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]> {
    const key = `${serializeObjectRef(object)}#${relation}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    return this.inner.subjectsFor(object, relation);
  }
  conditionFor(o: ObjectRef, r: string, s: Subject): Promise<TupleCondition | undefined> {
    return this.inner.conditionFor(o, r, s);
  }
  objectRelationsFor(subject: Subject): Promise<readonly ObjectRelation[]> {
    return this.inner.objectRelationsFor(subject);
  }
  objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    return this.inner.objectsOfType(type);
  }
  directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    return this.inner.directSubjectsOfType(type);
  }
  reset(): Promise<void> {
    this.counts.clear();
    return this.inner.reset();
  }
}

test('cycle: mutually-computed relations terminate (fenced), no hang', async () => {
  const json: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      { type: 'document', relations: { a: computed('b'), b: computed('a') } },
    ],
  };
  const built = buildModel(json);
  assert(built.ok);
  const engine = createEngine(built.value);
  const r = await engine.check({ object: 'document:1', relation: 'a', subject: 'user:x' });
  assert(r.ok);
  assertEquals(r.value, false); // cycle fenced → terminates false, does not hang
});

/** Chain rel0 → rel1 → … → relK(this[user]); reaching relK costs K hops. */
function chain(length: number): OpenFgaJsonModel {
  const relations: Record<string, OpenFgaUserset> = {};
  const meta: Record<string, typeof userMeta> = {};
  for (let i = 0; i < length; i++) relations[`rel${i}`] = computed(`rel${i + 1}`);
  relations[`rel${length}`] = THIS;
  meta[`rel${length}`] = userMeta;
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      { type: 'document', relations, metadata: { relations: meta } },
    ],
  };
}

test('depth cap: AT the limit resolves; ONE beyond is fenced (off-by-one, both sides)', async () => {
  const maxDepth = 4;

  const atLimit = buildModel(chain(maxDepth));
  assert(atLimit.ok);
  const e1 = createEngine(atLimit.value, { maxDepth });
  await e1.write([{ object: 'document:1', relation: `rel${maxDepth}`, subject: 'user:x' }]);
  const within = await e1.check({ object: 'document:1', relation: 'rel0', subject: 'user:x' });
  assert(within.ok);
  assertEquals(within.value, true);

  const beyond = buildModel(chain(maxDepth + 1));
  assert(beyond.ok);
  const e2 = createEngine(beyond.value, { maxDepth });
  await e2.write([{ object: 'document:1', relation: `rel${maxDepth + 1}`, subject: 'user:x' }]);
  const over = await e2.check({ object: 'document:1', relation: 'rel0', subject: 'user:x' });
  assert(!over.ok);
  assertEquals(over.error, 'max_depth_exceeded');
});

/** Diamond: top = left ∪ right; left = base; right = base; base = this[user]. */
const diamond: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: {
        base: THIS,
        left: computed('base'),
        right: computed('base'),
        top: { union: { child: [computed('left'), computed('right')] } },
      },
      metadata: { relations: { base: userMeta } },
    },
  ],
};

test('memo: diamond shared sub-node (base) is resolved once (store hit counter)', async () => {
  const built = buildModel(diamond);
  assert(built.ok);
  const store = new CountingStore();
  const engine = createEngine(built.value, { store });
  await engine.write([{ object: 'document:1', relation: 'base', subject: 'user:x' }]);

  const r = await engine.check({ object: 'document:1', relation: 'top', subject: 'user:x' });
  assert(r.ok && r.value === true);
  // base reached via both left and right, but memo collapses it to a single store access.
  assertEquals(store.counts.get('document:1#base'), 1);
});

test('memo key: distinct (o,r,s) do not collide', async () => {
  const built = buildModel(diamond);
  assert(built.ok);
  const engine = createEngine(built.value);
  await engine.write([{ object: 'document:1', relation: 'base', subject: 'user:x' }]);
  const granted = await engine.check({ object: 'document:1', relation: 'top', subject: 'user:x' });
  const denied = await engine.check({ object: 'document:1', relation: 'top', subject: 'user:y' });
  assert(granted.ok && granted.value === true);
  assert(denied.ok && denied.value === false); // distinct subject ⇒ distinct key, not a memo hit
});

test('fan-out: wide union N children == serial OR of each', async () => {
  const n = 8;
  const child: OpenFgaUserset[] = [];
  const relations: Record<string, OpenFgaUserset> = {};
  const meta: Record<string, typeof userMeta> = {};
  for (let i = 0; i < n; i++) {
    relations[`r${i}`] = THIS;
    meta[`r${i}`] = userMeta;
    child.push(computed(`r${i}`));
  }
  relations['any'] = { union: { child } };
  const json: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations,
        metadata: { relations: meta },
      },
    ],
  };
  const built = buildModel(json);
  assert(built.ok);
  const engine = createEngine(built.value);
  // grant only the last child ⇒ union still true; none granted ⇒ false.
  const grantLast: TupleInput[] = [
    {
      object: 'document:1',
      relation: `r${n - 1}`,
      subject: 'user:x',
    },
  ];
  await engine.write(grantLast);
  const some = await engine.check({ object: 'document:1', relation: 'any', subject: 'user:x' });
  const none = await engine.check({ object: 'document:1', relation: 'any', subject: 'user:y' });
  assert(some.ok && some.value === true);
  assert(none.ok && none.value === false);
});
