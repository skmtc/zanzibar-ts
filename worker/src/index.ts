// §10.6 — a minimal Cloudflare Worker exposing the engine over HTTP, backed by D1 (`D1Store`). This is both
// the first packaging of the deployable artifact AND the real-D1 smoke target: Miniflare runs it in actual
// workerd with a real D1 binding, so `worker/d1-smoke.test.mjs` validates the whole stack
// (Worker → engine → D1Store → workerd D1) and the `node:sqlite` shim's fidelity against the real thing.
//
// Scope is deliberately small: the model is EMBEDDED (a real product would store/version it — a later step),
// so only tuples + queries vary, keeping the smoke focused on D1 tuple persistence + check correctness in
// workerd. The HTTP boundary parses untrusted JSON through guards (no `any`/`as`) and a catch-all → 400.
// Routes: POST /migrate (apply the schema), POST /write {tuples}, POST /check {query}, POST /list {query}.

import { buildModel } from '@zts/core/model/build';
import { createEngine, type TupleInput } from '@zts/core/engine';
import { D1_SCHEMA, type D1Database, D1Store } from '@zts/core/store/d1';
import type { Consistency } from '@zts/core/store/session';
import type { OpenFgaJsonModel } from '@zts/model/openfga-model';

interface Env {
  readonly DB: D1Database;
}

const MODEL: OpenFgaJsonModel = {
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
      metadata: {
        relations: {
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const built = buildModel(MODEL);
if (!built.ok) throw new Error(`embedded model is invalid: ${built.error.message}`);
const MODEL_IR = built.value;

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

async function migrate(db: D1Database): Promise<void> {
  // Run each schema statement individually (D1's exec is finicky with multi-statement scripts).
  for (const stmt of D1_SCHEMA.split(';').map((s) => s.trim()).filter((s) => s.length > 0)) {
    await db.prepare(stmt).run();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== 'POST') return Response.json({ error: 'POST only' }, { status: 405 });
    const engine = createEngine(MODEL_IR, { store: new D1Store(env.DB) });
    try {
      if (url.pathname === '/migrate') {
        await migrate(env.DB);
        return Response.json({ ok: true });
      }
      const body: unknown = await request.json();
      if (url.pathname === '/write') {
        const raw = field(body, 'tuples');
        const tuples = (Array.isArray(raw) ? raw : [])
          .map(readTriple)
          .filter((t): t is TupleInput => t !== undefined);
        // The write's consistency token (§11) — pass it to a later /check for an at-least-as-fresh read.
        const token = await engine.write(tuples);
        return Response.json({ ok: true, written: tuples.length, token });
      }
      const query = readTriple(field(body, 'query'));
      if (query === undefined) return Response.json({ error: 'bad query' }, { status: 400 });
      const consistency = readConsistency(field(body, 'consistency'));
      if (url.pathname === '/check') {
        const r = await engine.check(query, consistency);
        return r.ok
          ? Response.json({ allowed: r.value })
          : Response.json({ error: r.error }, { status: 422 });
      }
      if (url.pathname === '/list') {
        const r = await engine.listObjects({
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
