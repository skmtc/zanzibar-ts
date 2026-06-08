// D1 `ModelStore` (CHECKLIST §12.3, docs/10-model-storage). Persists versioned authorization models as JSON
// TEXT in a `models` table, over the SAME minimal `D1Database` binding the tuple store uses — so production
// passes the Workers binding and tests pass the `node:sqlite` shim, and it must pass `runModelStoreContract`
// UNCHANGED (the point of pinning the contract). The engine is untouched: this is a sibling persistence
// concern to `D1Store`, not part of evaluation.
//
// Versioning: `seq` is a monotonic counter derived as `MAX(seq)+1`; the id is `formatModelId(seq)` so
// lexicographic order == creation order (matching MemoryModelStore). Model writes are rare and single-store, so
// the read-then-insert is not contended in practice; a future multi-tenant layer can scope `seq` per store_id.

import type { OpenFgaJsonModel } from '@zts/model/openfga-model';
import { parseOpenFgaModel } from '@/model/parse.ts';
import type { D1Database } from '@/store/d1.ts';
import { formatModelId, type ModelStore, type StoredModel } from '@/store/model-types.ts';

/** The canonical schema. Kept in sync with migrations/0002_init_models.sql. */
export const D1_MODELS_SCHEMA: string = `
CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  model_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS models_seq ON models (seq);
`;

const NEXT_SEQ = `SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM models`;
const INSERT = `INSERT INTO models (id, seq, model_json) VALUES (?, ?, ?)`;
const SELECT_BY_ID = `SELECT model_json FROM models WHERE id = ?`;
const SELECT_LATEST = `SELECT id, model_json FROM models ORDER BY seq DESC LIMIT 1`;
const SELECT_IDS = `SELECT id FROM models ORDER BY seq DESC`;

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
  constructor(db: D1Database) {
    this.#db = db;
  }

  async put(model: OpenFgaJsonModel): Promise<string> {
    const { results } = await this.#db.prepare(NEXT_SEQ).all();
    const seq = readNum(results[0], 'next');
    const id = formatModelId(seq);
    await this.#db.prepare(INSERT).bind(id, seq, JSON.stringify(model)).run();
    return id;
  }

  async get(id: string): Promise<OpenFgaJsonModel | undefined> {
    const { results } = await this.#db.prepare(SELECT_BY_ID).bind(id).all();
    if (results.length === 0) return undefined;
    return parseStored(readStr(results[0], 'model_json'));
  }

  async latest(): Promise<StoredModel | undefined> {
    const { results } = await this.#db.prepare(SELECT_LATEST).all();
    if (results.length === 0) return undefined;
    const id = readStr(results[0], 'id');
    if (id === undefined) return undefined;
    return { id, model: parseStored(readStr(results[0], 'model_json')) };
  }

  async list(): Promise<readonly string[]> {
    const { results } = await this.#db.prepare(SELECT_IDS).all();
    const ids: string[] = [];
    for (const row of results) {
      const id = readStr(row, 'id');
      if (id !== undefined) ids.push(id);
    }
    return ids;
  }

  async reset(): Promise<void> {
    await this.#db.exec('DELETE FROM models');
  }
}
