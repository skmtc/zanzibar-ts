// D1 `ModelStore` (CHECKLIST §12.3, docs/10-model-storage). Persists versioned authorization models as JSON
// TEXT in a `models` table, over the SAME minimal `D1Database` binding the tuple store uses — so production
// passes the Workers binding and tests pass the `node:sqlite` shim, and it must pass `runModelStoreContract`
// UNCHANGED (the point of pinning the contract). The engine is untouched: this is a sibling persistence
// concern to `D1Store`, not part of evaluation.
//
// Versioning: `seq` is a monotonic counter derived as `MAX(seq)+1` PER STORE (§13); the id is
// `formatModelId(seq)` so lexicographic order == creation order (matching MemoryModelStore). Model writes are
// rare, so the read-then-insert is seldom contended — but when two puts to one store race, they derive the same
// seq and collide on the PK, so `put` retries with a freshly-derived seq rather than losing a write. `storeId`
// (ctor; default `'default'`) partitions every query so many tenants share one `models` table — see
// `docs/11-multi-tenancy`.

import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { parseOpenFgaModel } from '#model/parse.ts';
import type { D1Database } from '#store/d1.ts';
import { formatModelId, type ModelStore, type StoredModel } from '#store/model-types.ts';

/** The canonical schema. `store_id` leads the PK so version ids are per-store sequences (§13). Kept in sync
 * with apps/worker/migrations/0002_init_models.sql. */
export const D1_MODELS_SCHEMA: string = `
CREATE TABLE IF NOT EXISTS models (
  store_id TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  model_json TEXT NOT NULL,
  PRIMARY KEY (store_id, id)
);
CREATE INDEX IF NOT EXISTS models_seq ON models (store_id, seq);
`;

/** Bounded retries for the optimistic `put` version assignment (see `put` — a concurrent-put PK collision
 * re-derives `seq` and retries). Model writes are rare, so contention is shallow; a small cap suffices. */
const MAX_PUT_ATTEMPTS = 8;

const NEXT_SEQ = `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM models WHERE store_id = ?`;
const INSERT = `INSERT INTO models (store_id, id, seq, model_json) VALUES (?, ?, ?, ?)`;
const SELECT_BY_ID = `SELECT model_json FROM models WHERE store_id = ? AND id = ?`;
const SELECT_LATEST = `SELECT id, model_json FROM models WHERE store_id = ? ORDER BY seq DESC LIMIT 1`;
const SELECT_IDS = `SELECT id FROM models WHERE store_id = ? ORDER BY seq DESC`;
const DELETE_STORE = `DELETE FROM models WHERE store_id = ?`;

function readStr(row: unknown, key: string): string | undefined {
  if (typeof row === 'object' && row !== null) {
    const v = Reflect.get(row, key);
    if (typeof v === 'string') return v;
  }
  return undefined;
}

function readNum(row: unknown, key: string): number {
  if (typeof row === 'object' && row !== null) {
    const v = Reflect.get(row, key);
    if (typeof v === 'number') return v;
  }
  return 0;
}

/** Re-hydrate a stored `model_json` TEXT cell into a typed model. A row we wrote must round-trip; a parse
 * failure means the stored data is corrupt — a genuine fault, so it throws (not a tri-state outcome). */
function parseStored(json: string | undefined): OpenFgaJsonModel {
  if (json === undefined) throw new Error('D1ModelStore: row is missing model_json');
  const parsed = parseOpenFgaModel(JSON.parse(json));
  if (!parsed.ok) {
    throw new Error(`D1ModelStore: stored model is corrupt — ${parsed.error.message}`);
  }
  return parsed.value;
}

export class D1ModelStore implements ModelStore {
  readonly #db: D1Database;
  readonly #storeId: string;
  /** `storeId` partitions this instance's model versions (§13); defaults to `'default'` for single-store use.
   * Version sequences are independent per store. */
  constructor(db: D1Database, storeId: string = 'default') {
    this.#db = db;
    this.#storeId = storeId;
  }

  async put(model: OpenFgaJsonModel): Promise<string> {
    const json = JSON.stringify(model);
    // Optimistic version assignment: derive `seq = MAX(seq)+1` then INSERT. Two concurrent puts to the same
    // store can derive the SAME seq and collide on the (store_id, id) PK — without a retry the loser's INSERT
    // throws and the write is lost. On collision we re-derive from the now-larger MAX and retry; the loop is
    // bounded so a genuine, persistent failure still surfaces rather than spinning.
    for (let attempt = 0; ; attempt++) {
      const { results } = await this.#db.prepare(NEXT_SEQ).bind(this.#storeId).all();
      const seq = readNum(results[0], 'next');
      const id = formatModelId(seq);
      try {
        await this.#db.prepare(INSERT).bind(this.#storeId, id, seq, json).run();
        return id;
      } catch (e) {
        // Last attempt, or the row already exists (a concurrent put won the id) — rethrow only when we are
        // out of retries; otherwise loop to re-derive a fresh seq.
        if (attempt >= MAX_PUT_ATTEMPTS - 1) throw e;
      }
    }
  }

  async get(id: string): Promise<OpenFgaJsonModel | undefined> {
    const { results } = await this.#db.prepare(SELECT_BY_ID).bind(this.#storeId, id).all();
    if (results.length === 0) return undefined;
    return parseStored(readStr(results[0], 'model_json'));
  }

  async latest(): Promise<StoredModel | undefined> {
    const { results } = await this.#db.prepare(SELECT_LATEST).bind(this.#storeId).all();
    if (results.length === 0) return undefined;
    const id = readStr(results[0], 'id');
    if (id === undefined) return undefined;
    return { id, model: parseStored(readStr(results[0], 'model_json')) };
  }

  async list(): Promise<readonly string[]> {
    const { results } = await this.#db.prepare(SELECT_IDS).bind(this.#storeId).all();
    const ids: string[] = [];
    for (const row of results) {
      const id = readStr(row, 'id');
      if (id !== undefined) ids.push(id);
    }
    return ids;
  }

  async reset(): Promise<void> {
    // Per-store: resetting one tenant's model history must not wipe another (§13).
    await this.#db.prepare(DELETE_STORE).bind(this.#storeId).run();
  }
}
