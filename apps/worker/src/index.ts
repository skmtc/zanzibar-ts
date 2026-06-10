// §10.6 + §12 — a minimal Cloudflare Worker exposing the engine over HTTP, backed by D1. Both the deployable
// artifact AND the real-D1 smoke target: `@cloudflare/vitest-pool-workers` runs the BUNDLED artifact in
// actual workerd with a real D1 binding, so `apps/worker/test/d1-smoke.test.ts` validates the whole stack
// (Worker → engine → D1 stores → workerd D1) and the `node:sqlite` shim's fidelity against the real thing.
//
// §12 made the model PERSISTENT/VERSIONED — the embedded model is gone. §13 made it MULTI-TENANT — every data
// route is scoped to a `/stores/:storeId/...` path, so many tenants share one D1 (the storeId scopes the
// per-request D1Store/D1ModelStore). `POST .../models {model}` parses untrusted JSON (parseOpenFgaModel, no
// `as`) + validates (buildModel) + stores a new version; `GET .../models` lists versions. check/write/list load
// a model per request (an optional `model_id`, else the latest) — so a check is version-addressable across a
// §8.8 model narrowing. The HTTP boundary parses untrusted JSON through guards and a catch-all → 400.
// Routes: POST /migrate (global) · {GET|POST} /stores/:storeId/models · POST /stores/:storeId/write {tuples,
//   model_id?} · POST /stores/:storeId/{check,list,list-users} {query, model_id?, consistency?}. For
//   /list-users the query's `subject` field carries the userType to enumerate (§14, the reverse of /list).

import { buildModel } from '@zanzibar-ts/core/model/build';
import { parseOpenFgaModel } from '@zanzibar-ts/core/model/parse';
import { createEngine, type Engine, type TupleInput } from '@zanzibar-ts/core/engine';
import type { TupleCondition } from '@zanzibar-ts/core/tuple/types';
import { D1_SCHEMA, type D1Database, D1Store } from '@zanzibar-ts/core/store/d1';
import { D1_MODELS_SCHEMA, D1ModelStore } from '@zanzibar-ts/core/store/model-d1';
import type { ModelStore } from '@zanzibar-ts/core/store/model-types';
import type { Consistency } from '@zanzibar-ts/core/store/session';

interface Env {
  readonly DB: D1Database;
}

/** Narrow an unknown JSON value to a `{object, relation, subject}` triple (a tuple OR a check query),
 * carrying an optional `condition: {name, context?}` (§15) for conditioned writes / contextual tuples. */
function readTriple(v: unknown): TupleInput | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const object = Reflect.get(v, 'object');
  const relation = Reflect.get(v, 'relation');
  const subject = Reflect.get(v, 'subject');
  if (typeof object === 'string' && typeof relation === 'string' && typeof subject === 'string') {
    const condition = readCondition(Reflect.get(v, 'condition'));
    return condition === undefined
      ? { object, relation, subject }
      : { object, relation, subject, condition };
  }
  return undefined;
}

/** Narrow a JSON value to a plain string-keyed object (the §15 CEL context / a condition's baked context). */
function readContext(v: unknown): Record<string, unknown> | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(v)) out[key] = Reflect.get(v, key);
  return out;
}

/** Narrow a JSON value to a tuple `condition: {name, context?}` (§15); undefined if it has no string name. */
function readCondition(v: unknown): TupleCondition | undefined {
  const name = field(v, 'name');
  if (typeof name !== 'string') return undefined;
  const context = readContext(field(v, 'context'));
  return context === undefined ? { name } : { name, context };
}

/** The request's ephemeral contextual tuples (§15), each a triple optionally `with` a condition. */
function readContextualTuples(v: unknown): readonly TupleInput[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const tuples = v.map(readTriple).filter((t): t is TupleInput => t !== undefined);
  return tuples.length > 0 ? tuples : undefined;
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
  const json =
    typeof modelId === 'string' ? await models.get(modelId) : (await models.latest())?.model;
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
  for (const stmt of schema
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.prepare(stmt).run();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const segments = url.pathname.split('/').filter((s) => s.length > 0);
    try {
      if (url.pathname === '/migrate') {
        if (request.method !== 'POST')
          return Response.json({ error: 'POST only' }, { status: 405 });
        await migrate(env.DB); // global — creates the shared tables
        return Response.json({ ok: true });
      }

      // Every data route is tenant-scoped: /stores/:storeId/{models,write,check,list} (§13).
      if (segments[0] !== 'stores' || segments.length < 3) {
        return Response.json(
          { error: 'route is /migrate or /stores/:storeId/{models,write,check,list}' },
          { status: 404 },
        );
      }
      const storeId = segments[1];
      const action = segments[2];
      const store = new D1Store(env.DB, storeId);
      const models = new D1ModelStore(env.DB, storeId);

      if (action === 'models' && request.method === 'GET') {
        return Response.json({ models: await models.list() });
      }
      if (request.method !== 'POST') return Response.json({ error: 'POST only' }, { status: 405 });

      const body: unknown = await request.json();

      if (action === 'models') {
        const parsed = parseOpenFgaModel(field(body, 'model'));
        if (!parsed.ok) return Response.json({ error: parsed.error.message }, { status: 422 });
        const built = buildModel(parsed.value); // semantic gate before persisting
        if (!built.ok) return Response.json({ error: built.error.message }, { status: 422 });
        const modelId = await models.put(parsed.value);
        return Response.json({ modelId });
      }

      const modelId = field(body, 'model_id');

      if (action === 'write') {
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
      // §15: a read may carry a CEL `context` (parameter values) + ephemeral `contextual_tuples`.
      const context = readContext(field(body, 'context'));
      const contextualTuples = readContextualTuples(field(body, 'contextual_tuples'));

      if (action === 'check') {
        const loaded = await engineFor(store, models, modelId);
        if (!loaded.ok) return Response.json({ error: loaded.error }, { status: loaded.status });
        const r = await loaded.engine.check(
          {
            object: query.object,
            relation: query.relation,
            subject: query.subject,
            context,
            contextualTuples,
          },
          consistency,
        );
        return r.ok
          ? Response.json({ allowed: r.value })
          : Response.json({ error: r.error }, { status: 422 });
      }

      if (action === 'list') {
        const loaded = await engineFor(store, models, modelId);
        if (!loaded.ok) return Response.json({ error: loaded.error }, { status: loaded.status });
        const r = await loaded.engine.listObjects(
          {
            type: query.object,
            relation: query.relation,
            subject: query.subject,
            context,
            contextualTuples,
          },
          consistency,
        );
        return r.ok
          ? Response.json({ objects: r.value })
          : Response.json({ error: r.error }, { status: 422 });
      }

      if (action === 'list-users') {
        // The query's `subject` field carries the userType to enumerate (§14, the reverse of /list).
        const loaded = await engineFor(store, models, modelId);
        if (!loaded.ok) return Response.json({ error: loaded.error }, { status: loaded.status });
        const r = await loaded.engine.listUsers(
          {
            object: query.object,
            relation: query.relation,
            userType: query.subject,
            context,
            contextualTuples,
          },
          consistency,
        );
        return r.ok
          ? Response.json({ users: r.value })
          : Response.json({ error: r.error }, { status: 422 });
      }

      return Response.json({ error: 'not found' }, { status: 404 });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
    }
  },
};
