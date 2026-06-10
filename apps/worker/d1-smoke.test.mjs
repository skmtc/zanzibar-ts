// §10.6 + §11 + §12 + §13 — real-D1 smoke. Runs the bundled Worker in ACTUAL workerd (via Miniflare) with a
// real D1 binding and drives it over HTTP: migrate → POST model → write → check/list, all under tenant-scoped
// /stores/:storeId/... routes. Validates the whole stack end-to-end (Worker → engine → D1 stores → workerd D1)
// and the fidelity of the node:sqlite shim (used by the offline contract/differential tests) against the REAL
// D1 engine. Run: `deno task bundle:worker` then `npm run smoke` (from worker/).
import { Miniflare } from 'miniflare';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(new URL('./dist/index.mjs', import.meta.url));
const mf = new Miniflare({ modules: true, scriptPath, d1Databases: { DB: 'zanzibar-ts-tuples' } });

async function req(method, path, body) {
  const res = await mf.dispatchFetch(`http://localhost${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const post = (path, body) => req('POST', path, body ?? {});

// A tenant-scoped client — every data route lives under /stores/:storeId/... (§13).
const api = (storeId) => {
  const base = `/stores/${storeId}`;
  return {
    putModel: (model) => post(`${base}/models`, { model }),
    listModels: () => req('GET', `${base}/models`),
    write: (tuples) => post(`${base}/write`, { tuples }),
    check: async (object, subject, extra) =>
      (await post(`${base}/check`, { query: { object, relation: 'viewer', subject }, ...extra }))
        .body.allowed,
    listDocs: async (subject, extra) =>
      [
        ...(
          await post(`${base}/list`, {
            query: { object: 'document', relation: 'viewer', subject },
            ...extra,
          })
        ).body.objects,
      ].sort(),
    // /list-users: the query's `subject` field carries the userType to enumerate (§14).
    listUsers: async (object, userType, extra) =>
      [
        ...(
          await post(`${base}/list-users`, {
            query: { object, relation: 'viewer', subject: userType },
            ...extra,
          })
        ).body.users,
      ].sort(),
  };
};

// document.viewer accepts BOTH user and group#member (v1); v2 NARROWS it to user only (a §8.8 evolution).
const model = (viewerTypes) => ({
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

try {
  assert.equal(
    (await post('/migrate')).status,
    200,
    'migrate applies both schemas to real D1 (global)',
  );

  const t1 = api('tenant-1');

  // §12 — publish model v1 under tenant-1, then list versions.
  const m1 = await t1.putModel(MODEL_V1);
  assert.equal(m1.status, 200);
  assert.equal(typeof m1.body.modelId, 'string', 'POST .../models returns a version id');
  const v1 = m1.body.modelId;
  assert.deepEqual((await t1.listModels()).body.models, [v1], 'GET .../models lists the version');
  // a structurally-broken model is rejected, not stored
  assert.equal((await t1.putModel({ schema_version: '1.1' })).status, 422);

  // anne ∈ group:eng; document:readme viewable via group:eng#member; document:secret only by carol (direct).
  const w = await t1.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
    { object: 'document:secret', relation: 'viewer', subject: 'user:carol' },
  ]);
  assert.equal(w.status, 200);
  assert.equal(w.body.written, 3);
  assert.equal(typeof w.body.token, 'string', '/write returns a consistency token (§11)');

  // §10.6 — SEPARATE requests read from PERSISTED D1, proving durability + the indirect (group→viewer) path.
  assert.equal(
    await t1.check('document:readme', 'user:anne'),
    true,
    'anne views readme via group:eng#member',
  );
  assert.equal(await t1.check('document:readme', 'user:bob'), false, 'bob is not a member');
  assert.equal(
    await t1.check('document:secret', 'user:carol'),
    true,
    'carol views secret directly',
  );
  assert.equal(await t1.check('document:secret', 'user:anne'), false, 'anne cannot view secret');

  // §11 — the bookmark from /write, passed as at-least-as-fresh, observes the write; an OLDER token still sees
  // a NEWER write (monotonic-read: a token is a freshness floor, not a snapshot).
  const fresh = (token) => ({ consistency: { mode: 'at-least-as-fresh', token } });
  assert.equal(
    await t1.check('document:readme', 'user:anne', fresh(w.body.token)),
    true,
    'zedtoken round-trip',
  );
  await t1.write([{ object: 'document:secret', relation: 'viewer', subject: 'group:eng#member' }]);
  assert.equal(
    await t1.check('document:secret', 'user:anne', fresh(w.body.token)),
    true,
    'an OLDER token still sees the NEWER write (monotonic read)',
  );

  // §12 — publish v2 (viewer narrowed to user only). A check is VERSION-ADDRESSABLE: under v1 anne still reaches
  // readme via group:eng#member; under v2 that tuple is orphaned (read-time type filtering, §8.8), so anne is
  // denied — but carol (a direct user) is unaffected. The latest (v2) governs an un-pinned check.
  const v2 = (await t1.putModel(MODEL_V2)).body.modelId;
  assert.notEqual(v2, v1, 'each publish is a new immutable version');

  assert.equal(
    await t1.check('document:readme', 'user:anne', { model_id: v1 }),
    true,
    'v1: anne via group',
  );
  assert.equal(
    await t1.check('document:readme', 'user:anne', { model_id: v2 }),
    false,
    'v2: group tuple orphaned',
  );
  assert.equal(
    await t1.check('document:readme', 'user:anne'),
    false,
    'latest (v2) governs un-pinned checks',
  );
  assert.equal(
    await t1.check('document:secret', 'user:carol', { model_id: v2 }),
    true,
    'v2: direct user unaffected',
  );

  // listObjects is version-addressable too: under v1 anne reaches both docs via group; under v2, neither.
  assert.deepEqual(
    await t1.listDocs('user:anne', { model_id: v1 }),
    ['document:readme', 'document:secret'],
    'v1 list',
  );
  assert.deepEqual(
    await t1.listDocs('user:anne', { model_id: v2 }),
    [],
    'v2 list: group paths orphaned',
  );

  // §14 — listUsers (the reverse): who can view readme? Under v1, anne via group:eng#member; under v2 the
  // group tuple is orphaned, so nobody. Version-addressable like the rest.
  assert.deepEqual(
    await t1.listUsers('document:readme', 'user', { model_id: v1 }),
    ['user:anne'],
    'v1 listUsers via group',
  );
  assert.deepEqual(
    await t1.listUsers('document:readme', 'user', { model_id: v2 }),
    [],
    'v2 listUsers: group orphaned',
  );

  // §13 — a SECOND tenant in the SAME D1 is fully isolated: its own model version sequence + its own tuples,
  // and a check never crosses the partition.
  const t2 = api('tenant-2');
  const t2v1 = (await t2.putModel(MODEL_V1)).body.modelId;
  assert.equal(
    t2v1,
    v1,
    "tenant-2's version sequence is independent (its first id == tenant-1's first id)",
  );
  await t2.write([{ object: 'document:readme', relation: 'viewer', subject: 'user:dave' }]);

  assert.equal(await t2.check('document:readme', 'user:dave'), true, 'tenant-2 sees its own grant');
  assert.equal(
    await t2.check('document:readme', 'user:anne'),
    false,
    'tenant-2 does NOT see tenant-1 tuples',
  );
  assert.equal(
    await t1.check('document:readme', 'user:dave', { model_id: v1 }),
    false,
    'tenant-1 does NOT see tenant-2 tuples',
  );
  assert.deepEqual(
    await t1.listModels().then((r) => r.body.models),
    [v2, v1],
    'tenant-1 still has its 2 versions',
  );
  assert.deepEqual((await t2.listModels()).body.models, [t2v1], 'tenant-2 has only its 1 version');

  // §15 — conditions/caveats (ABAC) through real workerd D1. A conditioned tuple grants only when its CEL
  // condition holds for the request `context`; a missing required parameter is an ERROR (422 condition_error),
  // NOT a deny; contextual tuples are ephemeral. Exercises the §15.3 value-column condition persistence too.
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
  assert.equal(
    await t3.check('document:c', 'user:jon', { context: { x: 10 } }),
    true,
    '§15 condition satisfied → allow',
  );
  assert.equal(
    await t3.check('document:c', 'user:jon', { context: { x: 200 } }),
    false,
    '§15 condition fails → deny',
  );
  // the persisted condition (D1 value columns) is re-read + re-evaluated on a fresh request.
  assert.equal(
    await t3.check('document:c', 'user:jon', { context: { x: 99 } }),
    true,
    '§15 persisted condition re-evaluated',
  );
  // a missing required parameter is an ERROR (422 condition_error), not a silent deny.
  const miss = await post('/stores/tenant-3/check', {
    query: { object: 'document:c', relation: 'viewer', subject: 'user:jon' },
  });
  assert.equal(miss.status, 422, '§15 missing param → 422');
  assert.equal(miss.body.error, 'condition_error', '§15 missing param surfaces condition_error');
  // an ephemeral conditioned contextual tuple grants only for this request — not persisted.
  const ctxTuple = {
    object: 'document:ephemeral',
    relation: 'viewer',
    subject: 'user:amy',
    condition: { name: 'x_less_than' },
  };
  assert.equal(
    await t3.check('document:ephemeral', 'user:amy', {
      context: { x: 5 },
      contextual_tuples: [ctxTuple],
    }),
    true,
    '§15 conditioned contextual tuple grants ephemerally',
  );
  assert.equal(
    await t3.check('document:ephemeral', 'user:amy', { context: { x: 5 } }),
    false,
    '§15 contextual tuple not persisted',
  );

  console.log(
    '✓ §10.6 D1 smoke: migrate→write→check/list through real workerd D1 (engine in workerd, tuples in D1)',
  );
  console.log(
    '✓ §11 consistency: /write returns a bookmark; an at-least-as-fresh /check honours it (monotonic read)',
  );
  console.log(
    '✓ §12 model storage: POST .../models versions a model; a check is version-addressable across a §8.8 narrowing',
  );
  console.log(
    '✓ §13 multi-tenancy: two stores share one D1; models + tuples + checks are fully partitioned by store_id',
  );
  console.log(
    '✓ §14 listUsers: the reverse of /list — who holds the relation — version-addressable through real workerd D1',
  );
  console.log(
    '✓ §15 caveats: a conditioned check honours context (allow/deny), missing param → 422 condition_error, contextual tuples are ephemeral — through real workerd D1',
  );
} finally {
  await mf.dispose();
}
