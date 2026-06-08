// A `node:sqlite`-backed `D1Database` shim for testing `D1Store` (CHECKLIST §3.3 D1 step). Cloudflare D1 IS
// SQLite, so an in-process `node:sqlite` `:memory:` database faithfully exercises the same SQL — letting the
// existing parameterized contract suite + the store differential run against `D1Store` OFFLINE in Deno, with
// no Workers deploy / Miniflare. Production uses the real Workers `D1Database` binding with the same
// `D1Store` class. Test-support only — never imported by production code or the engine bundle.

import { DatabaseSync, type StatementSync } from 'node:sqlite';
import {
  D1_SCHEMA,
  type D1Database,
  type D1DatabaseSession,
  type D1PreparedStatement,
  type D1Result,
} from '@/store/d1.ts';
import { D1_MODELS_SCHEMA } from '@/store/model-d1.ts';

type SqliteValue = string | number | bigint | null | Uint8Array;

/** Coerce a bound value to a SQLite-supported type. `D1Store` only ever binds strings, so this is total. */
function toSqlite(v: unknown): SqliteValue {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  if (v instanceof Uint8Array) return v;
  return null;
}

class SqliteStatement implements D1PreparedStatement {
  readonly #stmt: StatementSync;
  #args: SqliteValue[] = [];
  constructor(stmt: StatementSync) {
    this.#stmt = stmt;
  }
  bind(...values: unknown[]): D1PreparedStatement {
    this.#args = values.map(toSqlite);
    return this;
  }
  all(): Promise<D1Result> {
    return Promise.resolve({ results: this.#stmt.all(...this.#args) });
  }
  run(): Promise<unknown> {
    this.#stmt.run(...this.#args);
    return Promise.resolve(undefined);
  }
}

// A single in-process SQLite db is always fully consistent, so a "session" is the db itself with a
// monotonic bookmark counter — enough to exercise the §11 token round-trip + monotonicity offline. The
// counter advances per session so a post-write `getBookmark()` differs from a pre-write one.
class SqliteSession implements D1DatabaseSession {
  readonly #db: DatabaseSync;
  readonly #next: () => number;
  constructor(db: DatabaseSync, next: () => number) {
    this.#db = db;
    this.#next = next;
  }
  prepare(query: string): D1PreparedStatement {
    return new SqliteStatement(this.#db.prepare(query));
  }
  batch(statements: D1PreparedStatement[]): Promise<unknown> {
    return Promise.all(statements.map((s) => s.run()));
  }
  getBookmark(): string | null {
    return String(this.#next());
  }
}

class SqliteD1 implements D1Database {
  readonly #db: DatabaseSync;
  #bookmark = 0;
  constructor(db: DatabaseSync) {
    this.#db = db;
  }
  prepare(query: string): D1PreparedStatement {
    return new SqliteStatement(this.#db.prepare(query));
  }
  batch(statements: D1PreparedStatement[]): Promise<unknown> {
    return Promise.all(statements.map((s) => s.run()));
  }
  exec(query: string): Promise<unknown> {
    this.#db.exec(query);
    return Promise.resolve(undefined);
  }
  withSession(_constraintOrBookmark?: string): D1DatabaseSession {
    return new SqliteSession(this.#db, () => ++this.#bookmark);
  }
}

/** A fresh in-memory D1-compatible database with the `tuples` AND `models` schemas applied (both stores share
 * one shim db in tests; the extra table is harmless to tuple-only tests). */
export function makeSqliteD1(): D1Database {
  const db = new DatabaseSync(':memory:');
  db.exec(D1_SCHEMA);
  db.exec(D1_MODELS_SCHEMA);
  return new SqliteD1(db);
}
