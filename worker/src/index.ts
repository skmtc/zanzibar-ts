// §10.6 + §12 — a minimal Cloudflare Worker exposing the engine over HTTP, backed by D1. Both the deployable
// artifact AND the real-D1 smoke target: Miniflare runs it in actual workerd with a real D1 binding, so
// `worker/d1-smoke.test.mjs` validates the whole stack (Worker → engine → D1 stores → workerd D1) and the
// `node:sqlite` shim's fidelity against the real thing.
//
// §12 made the model PERSISTENT/VERSIONED — the embedded model is gone. `POST /models {model}` parses untrusted
// JSON (parseOpenFgaModel, no `as`) + validates (buildModel) + stores a new version (D1ModelStore), returning
// its id; `GET /models` lists versions. check/write/list load a model per request (an optional `model_id`, else
// the latest) — so a check is version-addressable across a §8.8 model narrowing. The HTTP boundary parses
// untrusted JSON through guards and a catch-all → 400.
// Routes: POST /migrate · POST /models {model} · GET /models · POST /write {tuples, model_id?} ·
//         POST /check {query, model_id?, consistency?} · POST /list {query, model_id?, consistency?}.

import { buildModel } from '@zts/core/model/build';
import { parseOpenFgaModel } from '@zts/core/model/parse';
import { createEngine, type Engine, type TupleInput } from '@zts/core/engine';
import { D1_SCHEMA, type D1Database, D1Store } from '@zts/core/store/d1';
import { D1_MODELS_SCHEMA, D1ModelStore } from '@zts/core/store/model-d1';
import type { ModelStore } from '@zts/core/store/model-types';
import type { Consistency } from '@zts/core/store/session';

interface Env {
  readonly DB: D1Database;
}

/** Narrow an unknown JSON value to a `{object, relation, subject}` triple (a tuple OR a check query). */
function readTriple(v: unknown): TupleInput | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const object = Reflect.get(v, 'object');
  const relation = Reflect.get(v, 'relation');
  const subject = Reflect.get(v, 'subject');
  if (typeof object === 'string' && typeof relation === 'string' && typeof subject === 'string') {
    return { object, relation, subject };
  }
  return undefined;
}

function field(body: unknown, key: string): unknown {
  return typeof body === 'object' && body !== null ? Reflect.get(body, key) : undefined;
}

/** Narrow an optional `{mode, token?}` JSON value to a `Consistency` (§11); undefined ⇒ engine default. */
function readConsistency(v: unknown): Consistency | undefined {
  const mode = field(v, 'mode');
  if (mode === 'minimize-latency' || mode === 'full-consistency') return { mode };
  if (mode === 'at-least-as-fresh') {
    const token = field(v, 'token');
    if (typeof token === 'string') return { mode, token };
  }
  return undefined;
}

/** Load + build the requested model version (an explicit `model_id`, else the latest). Errors are HTTP-shaped
 * so the caller can return them directly: 409 if no model is stored yet, 422 if a stored model fails to build
 * (it shouldn't — `POST /models` validates before storing). */
async function engineFor(
  store: D1Store,
  models: ModelStore,
  modelId: unknown,
): Promise<{ ok: true; engine: Engine } | { ok: false; status: number; error: string }> {
  const json = typeof modelId === 'string' ? await models.get(modelId) : (await models.latest())?.model;
  if (json === undefined) {
    return { ok: false, status: 409, error: 'no model — POST /models first' };
  }
  const built = buildModel(json);
  if (!built.ok) return { ok: false, status: 422, error: built.error.message };
  return { ok: true, engine: createEngine(built.value, { store }) };
}

async function migrate(db: D1Database): Promise<void> {
  // Run each schema statement individually (D1's exec is finicky with multi-statement scripts).
  const schema = `${D1_SCHEMA}\n${D1_MODELS_SCHEMA}`;
  for (const stmt of schema.split(';').map((s) => s.trim()).filter((s) => s.length > 0)) {
    await db.prepare(stmt).run();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const store = new D1Store(env.DB);
    const models = new D1ModelStore(env.DB);
    try {
      if (request.method === 'GET' && url.pathname === '/models') {
        return Response.json({ models: await models.list() });
      }
      if (request.method !== 'POST') return Response.json({ error: 'POST only' }, { status: 405 });

      if (url.pathname === '/migrate') {
        await migrate(env.DB);
        return Response.json({ ok: true });
      }

      const body: unknown = await request.json();

      if (url.pathname === '/models') {
        const parsed = parseOpenFgaModel(field(body, 'model'));
        if (!parsed.ok) return Response.json({ error: parsed.error.message }, { status: 422 });
        const built = buildModel(parsed.value); // semantic gate before persisting
        if (!built.ok) return Response.json({ error: built.error.message }, { status: 422 });
        const modelId = await models.put(parsed.value);
        return Response.json({ modelId });
      }

      const modelId = field(body, 'model_id');

      if (url.pathname === '/write') {
        const loaded = await engineFor(store, models, modelId);
        if (!loaded.ok) return Response.json({ error: loaded.error }, { status: loaded.status });
        const raw = field(body, 'tuples');
        const tuples = (Array.isArray(raw) ? raw : [])
          .map(readTriple)
          .filter((t): t is TupleInput => t !== undefined);
        // The write's consistency token (§11) — pass it to a later /check for an at-least-as-fresh read.
        const token = await loaded.engine.write(tuples);
        return Response.json({ ok: true, written: tuples.length, token });
      }

      const query = readTriple(field(body, 'query'));
      if (query === undefined) return Response.json({ error: 'bad query' }, { status: 400 });
      const consistency = readConsistency(field(body, 'consistency'));

      if (url.pathname === '/check') {
        const loaded = await engineFor(store, models, modelId);
        if (!loaded.ok) return Response.json({ error: loaded.error }, { status: loaded.status });
        const r = await loaded.engine.check(query, consistency);
        return r.ok
          ? Response.json({ allowed: r.value })
          : Response.json({ error: r.error }, { status: 422 });
      }

      if (url.pathname === '/list') {
        const loaded = await engineFor(store, models, modelId);
        if (!loaded.ok) return Response.json({ error: loaded.error }, { status: loaded.status });
        const r = await loaded.engine.listObjects({
          type: query.object,
          relation: query.relation,
          subject: query.subject,
        }, consistency);
        return r.ok
          ? Response.json({ objects: r.value })
          : Response.json({ error: r.error }, { status: 422 });
      }

      return Response.json({ error: 'not found' }, { status: 404 });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
    }
  },
};
