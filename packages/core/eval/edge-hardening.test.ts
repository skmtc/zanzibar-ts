// Edge hardening (CHECKLIST §8.7): the corners a generator rarely hits — unicode / very-long ids,
// empty models, huge fan-out, and concurrent checks (per-query memo isolation). Deterministic, offline.
// Cross-checked against the reference where a value (not just liveness) is asserted.
//
// `core → conformance` import IN A TEST (reference) — allowed; the boundary forbids the engine RUNTIME
// from importing conformance, not the test suite.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import {
  buildReferenceModel,
  check as referenceCheck,
} from '@zanzibar-ts/conformance/reference/evaluate';
import { ReferenceStore } from '@zanzibar-ts/conformance/reference/store';
import type { Tuple } from '@zanzibar-ts/conformance/ir/types';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';

const DIRECT_MODEL: OpenFgaJsonModel = {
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

function engineWith(model: OpenFgaJsonModel, tuples: readonly Tuple[]) {
  const built = buildModel(model);
  assert(built.ok, built.ok ? '' : built.error.message);
  const engine = createEngine(built.value);
  return engine
    .write(tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })))
    .then(() => engine);
}

function referenceWith(model: OpenFgaJsonModel, tuples: readonly Tuple[]) {
  const store = new ReferenceStore();
  for (const t of tuples) store.write(t);
  return { model: buildReferenceModel(model), store };
}

test('edge: unicode object and subject ids resolve and match the reference', async () => {
  const tuples: Tuple[] = [
    { object: 'document:文書', relation: 'viewer', user: 'user:ünïcödé' },
    { object: 'document:문서', relation: 'viewer', user: 'user:🦊' },
  ];
  const engine = await engineWith(DIRECT_MODEL, tuples);
  const ref = referenceWith(DIRECT_MODEL, tuples);
  for (const q of [
    { object: 'document:文書', user: 'user:ünïcödé' }, // true
    { object: 'document:문서', user: 'user:🦊' }, // true
    { object: 'document:文書', user: 'user:🦊' }, // false (wrong object)
  ]) {
    const ours = await engine.check({ object: q.object, relation: 'viewer', subject: q.user });
    assert(ours.ok);
    assertEquals(
      ours.value,
      referenceCheck(ref, { object: q.object, relation: 'viewer', subject: q.user }),
      `${q.object}@${q.user}`,
    );
  }
});

test('edge: very long ids round-trip through the store', async () => {
  const longId = 'a'.repeat(4000);
  const tuples: Tuple[] = [
    {
      object: `document:${longId}`,
      relation: 'viewer',
      user: `user:${longId}`,
    },
  ];
  const engine = await engineWith(DIRECT_MODEL, tuples);
  const hit = await engine.check({
    object: `document:${longId}`,
    relation: 'viewer',
    subject: `user:${longId}`,
  });
  const miss = await engine.check({
    object: `document:${longId}`,
    relation: 'viewer',
    subject: 'user:other',
  });
  assert(hit.ok && miss.ok);
  assertEquals(hit.value, true);
  assertEquals(miss.value, false);
});

test('edge: empty / minimal models surface the right errors', async () => {
  // a model with only `user` (no document type) — checking a document errors as type_not_found.
  const userOnly: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [{ type: 'user' }],
  };
  const e1 = await engineWith(userOnly, []);
  const r1 = await e1.check({ object: 'document:1', relation: 'viewer', subject: 'user:a' });
  assert(!r1.ok);
  assertEquals(r1.error, 'type_not_found');

  // a defined type missing the queried relation — relation_not_found.
  const noViewer: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations: { editor: { this: {} } },
        metadata: { relations: { editor: { directly_related_user_types: [{ type: 'user' }] } } },
      },
    ],
  };
  const e2 = await engineWith(noViewer, []);
  const r2 = await e2.check({ object: 'document:1', relation: 'viewer', subject: 'user:a' });
  assert(!r2.ok);
  assertEquals(r2.error, 'relation_not_found');
});

test('edge: huge fan-out (5000 direct subjects) — check + listObjects stay correct', async () => {
  const N = 5000;
  const tuples: Tuple[] = Array.from({ length: N }, (_, i) => ({
    object: 'document:1',
    relation: 'viewer',
    user: `user:u${i}`,
  }));
  const engine = await engineWith(DIRECT_MODEL, tuples);
  const present = await engine.check({
    object: 'document:1',
    relation: 'viewer',
    subject: 'user:u4999',
  });
  const absent = await engine.check({
    object: 'document:1',
    relation: 'viewer',
    subject: 'user:u5000',
  });
  assert(present.ok && absent.ok);
  assertEquals(present.value, true);
  assertEquals(absent.value, false);
  const lo = await engine.listObjects({ subject: 'user:u0', type: 'document', relation: 'viewer' });
  assert(lo.ok);
  assertEquals([...lo.value], ['document:1']); // candidate set is the single object, regardless of fan-out
});

test('edge: concurrent checks are isolated (per-query memo) — match sequential', async () => {
  // A model whose resolution shares sub-relations across queries, so a leaked memo would corrupt
  // neighbouring concurrent checks: viewer = editor ∪ owner; editor = owner.
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations: {
          owner: { this: {} },
          editor: { computedUserset: { relation: 'owner' } },
          viewer: { union: { child: [{ computedUserset: { relation: 'editor' } }, { this: {} }] } },
        },
        metadata: {
          relations: {
            owner: { directly_related_user_types: [{ type: 'user' }] },
            viewer: { directly_related_user_types: [{ type: 'user' }] },
          },
        },
      },
    ],
  };
  const tuples: Tuple[] = [
    { object: 'document:1', relation: 'owner', user: 'user:a' },
    { object: 'document:1', relation: 'viewer', user: 'user:b' },
  ];
  const engine = await engineWith(model, tuples);
  const ref = referenceWith(model, tuples);

  const queries = Array.from({ length: 200 }, (_, i) => ({
    object: 'document:1',
    relation: (['viewer', 'editor', 'owner'] as const)[i % 3],
    subject: `user:${(['a', 'b', 'c'] as const)[i % 3]}`,
  }));

  // sequential baseline
  const sequential: boolean[] = [];
  for (const q of queries) {
    const r = await engine.check(q);
    assert(r.ok);
    sequential.push(r.value);
  }
  // concurrent — must match exactly (no memo bleed across in-flight checks)
  const concurrent = await Promise.all(queries.map((q) => engine.check(q)));
  concurrent.forEach((r, i) => {
    assert(r.ok);
    assertEquals(
      r.value,
      sequential[i],
      `concurrent[${i}] ${queries[i].relation}@${queries[i].subject}`,
    );
    assertEquals(
      r.value,
      referenceCheck(ref, queries[i]),
      `vs reference ${queries[i].relation}@${queries[i].subject}`,
    );
  });
});
