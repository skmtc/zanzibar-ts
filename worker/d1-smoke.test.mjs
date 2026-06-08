// §10.6 — real-D1 smoke. Runs the bundled Worker in ACTUAL workerd (via Miniflare) with a real D1 binding,
// and drives it over HTTP: migrate → write → check/list. This validates the whole stack end-to-end
// (Worker → engine → D1Store → workerd D1) and, crucially, the fidelity of the `node:sqlite` shim used by the
// offline contract/differential tests against the REAL D1 engine. Run: `deno task bundle:worker` then
// `npm run smoke` (from worker/).
import { Miniflare } from 'miniflare';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(new URL('./dist/index.mjs', import.meta.url));
const mf = new Miniflare({ modules: true, scriptPath, d1Databases: { DB: 'zts-tuples' } });

async function post(path, body) {
  const res = await mf.dispatchFetch(`http://localhost${path}`, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
}

try {
  assert.equal((await post('/migrate')).status, 200, 'migrate applies the schema to real D1');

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

  // SEPARATE requests — reads come from PERSISTED D1, proving durability + the indirect (group→viewer) path
  // resolves correctly inside workerd.
  const check = async (object, subject) =>
    (await post('/check', { query: { object, relation: 'viewer', subject } })).body.allowed;

  assert.equal(await check('document:readme', 'user:anne'), true, 'anne views readme via group:eng#member');
  assert.equal(await check('document:readme', 'user:bob'), false, 'bob is not a member');
  assert.equal(await check('document:secret', 'user:carol'), true, 'carol views secret directly');
  assert.equal(await check('document:secret', 'user:anne'), false, 'anne cannot view secret');

  // listObjects through real D1 (the /list route reads query.object as the type).
  const list = await post('/list', {
    query: { object: 'document', relation: 'viewer', subject: 'user:anne' },
  });
  assert.deepEqual([...list.body.objects].sort(), ['document:readme']);

  console.log('✓ §10.6 D1 smoke: migrate→write→check/list through real workerd D1 (engine in workerd, tuples in D1)');
} finally {
  await mf.dispose();
}
