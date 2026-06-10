// Cloudflare D1 (`TupleStore`) implementation (CHECKLIST §3.3 / post-v1 D1 step, docs/07-engine-api). D1 is
// SQLite at the edge; this backs the same async `TupleStore` contract the in-memory store does, so the
// evaluator and the parameterized contract suite are UNCHANGED — D1 is purely additive. The store depends
// only on the injected `D1Database` binding (a minimal structural subset of Cloudflare's, below), so it is
// runtime-agnostic: production passes the Workers binding; tests pass a `node:sqlite`-backed shim
// (`d1-sqlite.ts`). No clever query batching yet — one query per evaluator hop, correctness-first; a
// read-through cache / sub-graph load is a documented follow-up.
//
// SQLite NULL subtlety: NULLs are DISTINCT under PRIMARY KEY/UNIQUE (so two `user:*` wildcards would both
// insert, breaking idempotent writes). The Subject union is therefore encoded with EMPTY-STRING sentinels
// for absent fields (a wildcard has id='' relation=''; a direct has relation=''), never NULL — `kind` drives
// re-hydration, so the sentinels are unambiguous.

import { match } from 'ts-pattern';
import type { ObjectRef, Subject, Tuple, TupleCondition } from '#tuple/types.ts';
import type { ObjectRelation } from '#store/types.ts';
import type { Consistency, ConsistencyToken, SessionStore, StoreSession } from '#store/session.ts';

// --- the minimal D1 binding surface (a structural subset of Cloudflare's `D1Database`) ----------------

export interface D1Result {
  readonly results: readonly unknown[];
}
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all(): Promise<D1Result>;
  run(): Promise<unknown>;
}
/** What the data ops need — `prepare` + `batch`. Both a `D1Database` and a `D1DatabaseSession` provide it,
 * so the `TupleStore` methods run identically against the db or a consistency session. */
export interface D1Queryable {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown>;
}
/** A D1 read-replication Session (§11): the same query surface plus the advancing bookmark (= zedtoken). */
export interface D1DatabaseSession extends D1Queryable {
  getBookmark(): string | null;
}
export interface D1Database extends D1Queryable {
  exec(query: string): Promise<unknown>;
  /** Open a Session; the constraint is `'first-primary'` / `'first-unconstrained'` or a prior bookmark. */
  withSession(constraintOrBookmark?: string): D1DatabaseSession;
}

/** The canonical schema. The full-tuple PRIMARY KEY gives idempotent writes (INSERT OR IGNORE) AND serves as
 * the FORWARD index (its prefix `store_id,object_type,object_id,relation` answers `subjectsFor`); the two extra
 * indexes serve `objectRelationsFor` (reverse) and `objectsOfType`. `store_id` LEADS the PK + both indexes so
 * many tenants share one table without colliding (§13). `condition_name`/`condition_context` are VALUE columns
 * (NOT in the PK — the condition is an attribute of the tuple key, §15; empty-string = no condition / no
 * context). Kept in sync with apps/worker/migrations/0001. */
export const D1_SCHEMA: string = `
CREATE TABLE IF NOT EXISTS tuples (
  store_id TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  subject_relation TEXT NOT NULL,
  condition_name TEXT NOT NULL DEFAULT '',
  condition_context TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, object_type, object_id, relation, subject_kind, subject_type, subject_id, subject_relation)
);
CREATE INDEX IF NOT EXISTS tuples_reverse ON tuples (store_id, subject_kind, subject_type, subject_id, subject_relation);
CREATE INDEX IF NOT EXISTS tuples_object ON tuples (store_id, object_type);
`;

// --- Subject ⇄ columns (empty-string sentinels, never NULL) ------------------------------------------

interface SubjectCols {
  readonly kind: string;
  readonly type: string;
  readonly id: string;
  readonly relation: string;
}

function subjectCols(s: Subject): SubjectCols {
  return match(s)
    .with(
      { kind: 'direct' },
      (d): SubjectCols => ({ kind: 'direct', type: d.type, id: d.id, relation: '' }),
    )
    .with(
      { kind: 'userset' },
      (u): SubjectCols => ({ kind: 'userset', type: u.type, id: u.id, relation: u.relation }),
    )
    .with(
      { kind: 'wildcard' },
      (w): SubjectCols => ({ kind: 'wildcard', type: w.type, id: '', relation: '' }),
    )
    .exhaustive();
}

function readStr(row: unknown, key: string): string {
  if (typeof row === 'object' && row !== null) {
    const v = Reflect.get(row, key);
    if (typeof v === 'string') return v;
  }
  return '';
}

function rowToSubject(row: unknown): Subject {
  const type = readStr(row, 'subject_type');
  return match(readStr(row, 'subject_kind'))
    .with(
      'userset',
      (): Subject => ({
        kind: 'userset',
        type,
        id: readStr(row, 'subject_id'),
        relation: readStr(row, 'subject_relation'),
      }),
    )
    .with('wildcard', (): Subject => ({ kind: 'wildcard', type }))
    .otherwise((): Subject => ({ kind: 'direct', type, id: readStr(row, 'subject_id') }));
}

const rowToObjectRef = (row: unknown): ObjectRef => ({
  type: readStr(row, 'object_type'),
  id: readStr(row, 'object_id'),
});

const rowToObjectRelation = (row: unknown): ObjectRelation => ({
  object: rowToObjectRef(row),
  relation: readStr(row, 'relation'),
});

// --- SQL --------------------------------------------------------------------------------------------

const COLS =
  'store_id,object_type,object_id,relation,subject_kind,subject_type,subject_id,subject_relation';
const INSERT = `INSERT OR IGNORE INTO tuples (${COLS},condition_name,condition_context) VALUES (?,?,?,?,?,?,?,?,?,?)`;
const DELETE_ONE = `DELETE FROM tuples WHERE store_id=? AND object_type=? AND object_id=? AND relation=? AND subject_kind=? AND subject_type=? AND subject_id=? AND subject_relation=?`;
const SELECT_SUBJECTS = `SELECT subject_kind,subject_type,subject_id,subject_relation FROM tuples WHERE store_id=? AND object_type=? AND object_id=? AND relation=?`;
const SELECT_OBJREL = `SELECT DISTINCT object_type,object_id,relation FROM tuples WHERE store_id=? AND subject_kind=? AND subject_type=? AND subject_id=? AND subject_relation=?`;
const SELECT_OBJECTS = `SELECT DISTINCT object_type,object_id FROM tuples WHERE store_id=? AND object_type=?`;
const SELECT_DIRECT_SUBJECTS = `SELECT DISTINCT subject_type,subject_id FROM tuples WHERE store_id=? AND subject_kind='direct' AND subject_type=?`;
const SELECT_CONDITION = `SELECT condition_name,condition_context FROM tuples WHERE store_id=? AND object_type=? AND object_id=? AND relation=? AND subject_kind=? AND subject_type=? AND subject_id=? AND subject_relation=?`;
const DELETE_STORE = `DELETE FROM tuples WHERE store_id=?`;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// --- consistency sessions (§11, docs/09) -------------------------------------------------------------

/** Map a requested {@link Consistency} to a D1 Session constraint (the table in docs/09). */
function constraintFor(consistency: Consistency): string {
  return match(consistency)
    .with({ mode: 'minimize-latency' }, () => 'first-unconstrained')
    .with({ mode: 'at-least-as-fresh' }, (c) => c.token)
    .with({ mode: 'full-consistency' }, () => 'first-primary')
    .exhaustive();
}

/** Present a D1 Session as a `D1Database` so a session-scoped `D1Store` runs its data ops through the
 * session's bookmark window. `exec`/`withSession` fall back to the parent db (not used mid-session). */
function sessionDatabase(session: D1DatabaseSession, db: D1Database): D1Database {
  return {
    prepare: (q) => session.prepare(q),
    batch: (stmts) => session.batch(stmts),
    exec: (q) => db.exec(q),
    withSession: (c) => db.withSession(c),
  };
}

export class D1Store implements SessionStore {
  readonly #db: D1Database;
  readonly #storeId: string;
  /** `storeId` partitions this instance's tuples (§13); defaults to `'default'` for single-store/embedded use.
   * A multi-tenant deploy passes the per-request tenant id so many stores share one D1 table. */
  constructor(db: D1Database, storeId: string = 'default') {
    this.#db = db;
    this.#storeId = storeId;
  }

  // Open a D1 read-replication Session at the requested consistency; the session-scoped store runs its
  // reads/writes through it and `bookmark()` reports the advanced bookmark (= the consistency token).
  session(consistency: Consistency): StoreSession {
    const session = this.#db.withSession(constraintFor(consistency));
    const store = new D1Store(sessionDatabase(session, this.#db), this.#storeId);
    return {
      store,
      bookmark: (): Promise<ConsistencyToken> => Promise.resolve(session.getBookmark() ?? ''),
    };
  }

  async write(tuples: readonly Tuple[]): Promise<void> {
    if (tuples.length === 0) return;
    await this.#db.batch(
      tuples.map((t) => {
        const s = subjectCols(t.subject);
        // condition (§15): empty-string sentinels for "no condition"; context as JSON TEXT. Value columns, so
        // a duplicate-key INSERT OR IGNORE keeps the first write's condition (first-wins, matching MemoryStore).
        const condName = t.condition?.name ?? '';
        const condCtx =
          t.condition?.context !== undefined ? JSON.stringify(t.condition.context) : '';
        return this.#db
          .prepare(INSERT)
          .bind(
            this.#storeId,
            t.object.type,
            t.object.id,
            t.relation,
            s.kind,
            s.type,
            s.id,
            s.relation,
            condName,
            condCtx,
          );
      }),
    );
  }

  async delete(tuples: readonly Tuple[]): Promise<void> {
    if (tuples.length === 0) return;
    await this.#db.batch(
      tuples.map((t) => {
        const s = subjectCols(t.subject);
        return this.#db
          .prepare(DELETE_ONE)
          .bind(
            this.#storeId,
            t.object.type,
            t.object.id,
            t.relation,
            s.kind,
            s.type,
            s.id,
            s.relation,
          );
      }),
    );
  }

  async subjectsFor(object: ObjectRef, relation: string): Promise<readonly Subject[]> {
    const { results } = await this.#db
      .prepare(SELECT_SUBJECTS)
      .bind(this.#storeId, object.type, object.id, relation)
      .all();
    return results.map(rowToSubject);
  }

  async conditionFor(
    object: ObjectRef,
    relation: string,
    subject: Subject,
  ): Promise<TupleCondition | undefined> {
    const s = subjectCols(subject);
    const { results } = await this.#db
      .prepare(SELECT_CONDITION)
      .bind(this.#storeId, object.type, object.id, relation, s.kind, s.type, s.id, s.relation)
      .all();
    const row = results[0];
    if (row === undefined) return undefined;
    const name = readStr(row, 'condition_name');
    if (name === '') return undefined;
    const ctx = readStr(row, 'condition_context');
    if (ctx === '') return { name };
    const parsed: unknown = JSON.parse(ctx);
    return isRecord(parsed) ? { name, context: parsed } : { name };
  }

  async objectRelationsFor(subject: Subject): Promise<readonly ObjectRelation[]> {
    const s = subjectCols(subject);
    const { results } = await this.#db
      .prepare(SELECT_OBJREL)
      .bind(this.#storeId, s.kind, s.type, s.id, s.relation)
      .all();
    return results.map(rowToObjectRelation);
  }

  async objectsOfType(type: string): Promise<readonly ObjectRef[]> {
    const { results } = await this.#db.prepare(SELECT_OBJECTS).bind(this.#storeId, type).all();
    return results.map(rowToObjectRef);
  }

  async directSubjectsOfType(type: string): Promise<readonly Subject[]> {
    const { results } = await this.#db
      .prepare(SELECT_DIRECT_SUBJECTS)
      .bind(this.#storeId, type)
      .all();
    return results.map(
      (row): Subject => ({
        kind: 'direct',
        type,
        id: readStr(row, 'subject_id'),
      }),
    );
  }

  async reset(): Promise<void> {
    // Per-store: resetting one tenant must not wipe another (§13).
    await this.#db.prepare(DELETE_STORE).bind(this.#storeId).run();
  }
}
