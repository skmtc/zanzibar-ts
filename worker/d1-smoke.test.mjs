// §10.6 + §11 + §12 — real-D1 smoke. Runs the bundled Worker in ACTUAL workerd (via Miniflare) with a real D1
// binding and drives it over HTTP: migrate → POST model → write → check/list. Validates the whole stack
// end-to-end (Worker → engine → D1 stores → workerd D1) and the fidelity of the node:sqlite shim (used by the
// offline contract/differential tests) against the REAL D1 engine. Run: `deno task bundle:worker` then
// `npm run smoke` (from worker/).
import { Miniflare } from 'miniflare';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(new URL('./dist/index.mjs', import.meta.url));
const mf = new Miniflare({ modules: true, scriptPath, d1Databases: { DB: 'zts-tuples' } });

async function req(method, path, body) {
  const res = await mf.dispatchFetch(`http://localhost${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const post = (path, body) => req('POST', path, body ?? {});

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
          member: { directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }] },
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
  assert.equal((await post('/migrate')).status, 200, 'migrate applies both schemas to real D1');

  // §12 — publish model v1, then list versions.
  const m1 = await post('/models', { model: MODEL_V1 });
  assert.equal(m1.status, 200);
  assert.equal(typeof m1.body.modelId, 'string', 'POST /models returns a version id');
  const v1 = m1.body.modelId;
  assert.deepEqual((await req('GET', '/models')).body.models, [v1], 'GET /models lists the version');
  // a structurally-broken model is rejected, not stored
  assert.equal((await post('/models', { model: { schema_version: '1.1' } })).status, 422);

  // anne ∈ group:eng; document:readme viewable via group:eng#member; document:secret only by carol (direct).
  const w = await post('/write', {
    tuples: [
      { object: 'group:eng', relation: 'member', subject: 'user:anne' },
      { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
      { object: 'document:secret', relation: 'viewer', subject: 'user:carol' },
    ],
  });
  assert.equal(w.status, 200);
  assert.equal(w.body.written, 3);
  assert.equal(typeof w.body.token, 'string', '/write returns a consistency token (§11)');

  // §10.6 — SEPARATE requests read from PERSISTED D1, proving durability + the indirect (group→viewer) path.
  const check = async (object, subject, extra) =>
    (await post('/check', { query: { object, relation: 'viewer', subject }, ...extra })).body.allowed;

  assert.equal(await check('document:readme', 'user:anne'), true, 'anne views readme via group:eng#member');
  assert.equal(await check('document:readme', 'user:bob'), false, 'bob is not a member');
  assert.equal(await check('document:secret', 'user:carol'), true, 'carol views secret directly');
  assert.equal(await check('document:secret', 'user:anne'), false, 'anne cannot view secret');

  // §11 — the bookmark from /write, passed as at-least-as-fresh, observes the write; an OLDER token still sees
  // a NEWER write (monotonic-read: a token is a freshness floor, not a snapshot).
  const fresh = (token) => ({ consistency: { mode: 'at-least-as-fresh', token } });
  assert.equal(await check('document:readme', 'user:anne', fresh(w.body.token)), true, 'zedtoken round-trip');
  await post('/write', {
    tuples: [{ object: 'document:secret', relation: 'viewer', subject: 'group:eng#member' }],
  });
  assert.equal(
    await check('document:secret', 'user:anne', fresh(w.body.token)),
    true,
    'an OLDER token still sees the NEWER write (monotonic read)',
  );

  // §12 — publish v2 (viewer narrowed to user only). A check is now VERSION-ADDRESSABLE: under v1 anne still
  // reaches readme via group:eng#member; under v2 that tuple is orphaned (read-time type filtering, §8.8), so
  // anne is denied — but carol (a direct user) is unaffected. The latest (v2) governs an un-pinned check.
  const m2 = await post('/models', { model: MODEL_V2 });
  const v2 = m2.body.modelId;
  assert.notEqual(v2, v1, 'each publish is a new immutable version');

  assert.equal(await check('document:readme', 'user:anne', { model_id: v1 }), true, 'v1: anne via group');
  assert.equal(await check('document:readme', 'user:anne', { model_id: v2 }), false, 'v2: group tuple orphaned');
  assert.equal(await check('document:readme', 'user:anne'), false, 'latest (v2) governs un-pinned checks');
  assert.equal(await check('document:secret', 'user:carol', { model_id: v2 }), true, 'v2: direct user unaffected');

  // listObjects is version-addressable too: under v1 anne reaches both docs via group; under v2, neither.
  const list = async (extra) =>
    [...(await post('/list', { query: { object: 'document', relation: 'viewer', subject: 'user:anne' }, ...extra }))
      .body.objects].sort();
  assert.deepEqual(await list({ model_id: v1 }), ['document:readme', 'document:secret'], 'v1 list via group');
  assert.deepEqual(await list({ model_id: v2 }), [], 'v2 list: group paths orphaned');

  console.log('✓ §10.6 D1 smoke: migrate→write→check/list through real workerd D1 (engine in workerd, tuples in D1)');
  console.log('✓ §11 consistency: /write returns a bookmark; an at-least-as-fresh /check honours it (monotonic read)');
  console.log('✓ §12 model storage: POST /models versions a model; a check is version-addressable across a §8.8 narrowing');
} finally {
  await mf.dispose();
}
