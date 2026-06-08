// A `node:sqlite`-backed `D1Database` shim for testing `D1Store` (CHECKLIST §3.3 D1 step). Cloudflare D1 IS
// SQLite, so an in-process `node:sqlite` `:memory:` database faithfully exercises the same SQL — letting the
// existing parameterized contract suite + the store differential run against `D1Store` OFFLINE in Deno, with
// no Workers deploy / Miniflare. Production uses the real Workers `D1Database` binding with the same
// `D1Store` class. Test-support only — never imported by production code or the engine bundle.

import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { D1_SCHEMA, type D1Database, type D1PreparedStatement, type D1Result } from '@/store/d1.ts';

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

class SqliteD1 implements D1Database {
  readonly #db: DatabaseSync;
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
}

/** A fresh in-memory D1-compatible database with the `tuples` schema applied. */
export function makeSqliteD1(): D1Database {
  const db = new DatabaseSync(':memory:');
  db.exec(D1_SCHEMA);
  return new SqliteD1(db);
}
