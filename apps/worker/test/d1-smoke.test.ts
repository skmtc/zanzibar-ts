// §10.6 + §11 + §12 + §13 — real-D1 smoke, run INSIDE workerd via @cloudflare/vitest-pool-workers.
// `SELF` is the bundled Worker (wrangler.toml `main = dist/index.mjs`) with a real D1 binding; every
// request below crosses workerd's HTTP boundary: migrate → POST model → write → check/list, all under
// tenant-scoped /stores/:storeId/... routes. Validates the whole stack end-to-end (Worker → engine →
// D1 stores → workerd D1) and the fidelity of the node:sqlite shim (used by the offline
// contract/differential tests) against the REAL D1 engine.
// Run from the repo root: `pnpm bundle:worker` then `pnpm smoke`.
//
// The tests are ONE sequential narrative sharing worker + D1 state across the file —
// run the whole file, not a single test.
import { SELF } from 'cloudflare:test';
import { expect, test } from 'vitest';

interface JsonResponse {
  readonly status: number;
  // unknown-shaped JSON body — each call site asserts the fields it relies on
  readonly body: Record<string, unknown>;
}

async function req(method: string, path: string, body?: unknown): Promise<JsonResponse> {
  const res = await SELF.fetch(`http://localhost${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const post = (path: string, body?: unknown): Promise<JsonResponse> => req('POST', path, body ?? {});

interface CheckExtra {
  readonly model_id?: unknown;
  readonly consistency?: unknown;
  readonly context?: unknown;
  readonly contextual_tuples?: unknown;
}

// A tenant-scoped client — every data route lives under /stores/:storeId/... (§13).
function api(storeId: string) {
  const base = `/stores/${storeId}`;
  return {
    putModel: (model: unknown) => post(`${base}/models`, { model }),
    listModels: () => req('GET', `${base}/models`),
    write: (tuples: readonly unknown[]) => post(`${base}/write`, { tuples }),
    check: async (object: string, subject: string, extra?: CheckExtra): Promise<unknown> =>
      (await post(`${base}/check`, { query: { object, relation: 'viewer', subject }, ...extra }))
        .body['allowed'],
    listDocs: async (subject: string, extra?: CheckExtra): Promise<unknown[]> =>
      [
        ...((
          await post(`${base}/list`, {
            query: { object: 'document', relation: 'viewer', subject },
            ...extra,
          })
        ).body['objects'] as unknown[]),
      ].sort(),
    // /list-users: the query's `subject` field carries the userType to enumerate (§14).
    listUsers: async (object: string, userType: string, extra?: CheckExtra): Promise<unknown[]> =>
      [
        ...((
          await post(`${base}/list-users`, {
            query: { object, relation: 'viewer', subject: userType },
            ...extra,
          })
        ).body['users'] as unknown[]),
      ].sort(),
  };
}

// document.viewer accepts BOTH user and group#member (v1); v2 NARROWS it to user only (a §8.8 evolution).
const model = (viewerTypes: readonly Record<string, unknown>[]) => ({
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: {
        relations: {
          member: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: viewerTypes } } },
    },
  ],
});
const MODEL_V1 = model([{ type: 'user' }, { type: 'group', relation: 'member' }]);
const MODEL_V2 = model([{ type: 'user' }]); // narrowed — group#member no longer assignable to viewer

const t1 = api('tenant-1');
// narrative state threaded across the sequential tests:
let v1 = '';
let v2 = '';
let writeToken = '';

test('§10.6 migrate applies both schemas to real D1 (global)', async () => {
  expect((await post('/migrate')).status).toBe(200);
});

test('§12 publish model v1 under tenant-1, list versions, reject a broken model', async () => {
  const m1 = await t1.putModel(MODEL_V1);
  expect(m1.status).toBe(200);
  expect(typeof m1.body['modelId'], 'POST .../models returns a version id').toBe('string');
  v1 = m1.body['modelId'] as string;
  expect((await t1.listModels()).body['models'], 'GET .../models lists the version').toEqual([v1]);
  // a structurally-broken model is rejected, not stored
  expect((await t1.putModel({ schema_version: '1.1' })).status).toBe(422);
});

test('§10.6 write + check/list from PERSISTED D1 across separate requests', async () => {
  // anne ∈ group:eng; document:readme viewable via group:eng#member; document:secret only by carol (direct).
  const w = await t1.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
    { object: 'document:secret', relation: 'viewer', subject: 'user:carol' },
  ]);
  expect(w.status).toBe(200);
  expect(w.body['written']).toBe(3);
  expect(typeof w.body['token'], '/write returns a consistency token (§11)').toBe('string');
  writeToken = w.body['token'] as string;

  // SEPARATE requests read from PERSISTED D1, proving durability + the indirect (group→viewer) path.
  expect(await t1.check('document:readme', 'user:anne'), 'anne via group:eng#member').toBe(true);
  expect(await t1.check('document:readme', 'user:bob'), 'bob is not a member').toBe(false);
  expect(await t1.check('document:secret', 'user:carol'), 'carol views secret directly').toBe(true);
  expect(await t1.check('document:secret', 'user:anne'), 'anne cannot view secret').toBe(false);
});

test('§11 consistency: at-least-as-fresh honours the bookmark; older token still sees newer write', async () => {
  const fresh = (token: string): CheckExtra => ({
    consistency: { mode: 'at-least-as-fresh', token },
  });
  expect(
    await t1.check('document:readme', 'user:anne', fresh(writeToken)),
    'zedtoken round-trip',
  ).toBe(true);
  await t1.write([{ object: 'document:secret', relation: 'viewer', subject: 'group:eng#member' }]);
  expect(
    await t1.check('document:secret', 'user:anne', fresh(writeToken)),
    'an OLDER token still sees the NEWER write (monotonic read: a token is a freshness floor)',
  ).toBe(true);
});

test('§12 model evolution: a check is version-addressable across a §8.8 narrowing', async () => {
  // v2 narrows viewer to user only. Under v1 anne still reaches readme via group:eng#member; under
  // v2 that tuple is orphaned (read-time type filtering), so anne is denied — but carol (a direct
  // user) is unaffected. The latest (v2) governs an un-pinned check.
  v2 = (await t1.putModel(MODEL_V2)).body['modelId'] as string;
  expect(v2, 'each publish is a new immutable version').not.toBe(v1);

  expect(await t1.check('document:readme', 'user:anne', { model_id: v1 }), 'v1: via group').toBe(
    true,
  );
  expect(
    await t1.check('document:readme', 'user:anne', { model_id: v2 }),
    'v2: group tuple orphaned',
  ).toBe(false);
  expect(await t1.check('document:readme', 'user:anne'), 'latest (v2) governs un-pinned').toBe(
    false,
  );
  expect(
    await t1.check('document:secret', 'user:carol', { model_id: v2 }),
    'v2: direct user unaffected',
  ).toBe(true);

  // listObjects is version-addressable too: under v1 anne reaches both docs via group; under v2, neither.
  expect(await t1.listDocs('user:anne', { model_id: v1 })).toEqual([
    'document:readme',
    'document:secret',
  ]);
  expect(await t1.listDocs('user:anne', { model_id: v2 }), 'v2: group paths orphaned').toEqual([]);
});

test('§14 listUsers (the reverse) is version-addressable through real workerd D1', async () => {
  // who can view readme? Under v1, anne via group:eng#member; under v2 the group tuple is orphaned.
  expect(await t1.listUsers('document:readme', 'user', { model_id: v1 })).toEqual(['user:anne']);
  expect(await t1.listUsers('document:readme', 'user', { model_id: v2 })).toEqual([]);
});

test('§13 multi-tenancy: a second tenant in the SAME D1 is fully isolated', async () => {
  // its own model version sequence + its own tuples; a check never crosses the partition.
  const t2 = api('tenant-2');
  const t2v1 = (await t2.putModel(MODEL_V1)).body['modelId'] as string;
  expect(t2v1, "tenant-2's version sequence is independent (first id == tenant-1's first)").toBe(
    v1,
  );
  await t2.write([{ object: 'document:readme', relation: 'viewer', subject: 'user:dave' }]);

  expect(await t2.check('document:readme', 'user:dave'), 'tenant-2 sees its own grant').toBe(true);
  expect(
    await t2.check('document:readme', 'user:anne'),
    'tenant-2 does NOT see tenant-1 tuples',
  ).toBe(false);
  expect(
    await t1.check('document:readme', 'user:dave', { model_id: v1 }),
    'tenant-1 does NOT see tenant-2 tuples',
  ).toBe(false);
  expect((await t1.listModels()).body['models'], 'tenant-1 still has its 2 versions').toEqual([
    v2,
    v1,
  ]);
  expect((await t2.listModels()).body['models'], 'tenant-2 has only its 1 version').toEqual([t2v1]);
});

test('§15 caveats (ABAC) through real workerd D1: context, condition_error, contextual tuples', async () => {
  // A conditioned tuple grants only when its CEL condition holds for the request `context`; a missing
  // required parameter is an ERROR (422 condition_error), NOT a deny; contextual tuples are ephemeral.
  // Exercises the §15.3 value-column condition persistence too.
  const t3 = api('tenant-3');
  const CONDMODEL = {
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
  await t3.putModel(CONDMODEL);
  await t3.write([
    {
      object: 'document:c',
      relation: 'viewer',
      subject: 'user:jon',
      condition: { name: 'x_less_than' },
    },
  ]);
  expect(
    await t3.check('document:c', 'user:jon', { context: { x: 10 } }),
    'condition satisfied → allow',
  ).toBe(true);
  expect(
    await t3.check('document:c', 'user:jon', { context: { x: 200 } }),
    'condition fails → deny',
  ).toBe(false);
  // the persisted condition (D1 value columns) is re-read + re-evaluated on a fresh request.
  expect(
    await t3.check('document:c', 'user:jon', { context: { x: 99 } }),
    'persisted condition re-evaluated',
  ).toBe(true);
  // a missing required parameter is an ERROR (422 condition_error), not a silent deny.
  const miss = await post('/stores/tenant-3/check', {
    query: { object: 'document:c', relation: 'viewer', subject: 'user:jon' },
  });
  expect(miss.status, 'missing param → 422').toBe(422);
  expect(miss.body['error'], 'missing param surfaces condition_error').toBe('condition_error');
  // an ephemeral conditioned contextual tuple grants only for this request — not persisted.
  const ctxTuple = {
    object: 'document:ephemeral',
    relation: 'viewer',
    subject: 'user:amy',
    condition: { name: 'x_less_than' },
  };
  expect(
    await t3.check('document:ephemeral', 'user:amy', {
      context: { x: 5 },
      contextual_tuples: [ctxTuple],
    }),
    'conditioned contextual tuple grants ephemerally',
  ).toBe(true);
  expect(
    await t3.check('document:ephemeral', 'user:amy', { context: { x: 5 } }),
    'contextual tuple not persisted',
  ).toBe(false);
});
