-- D1 migration 0002 — versioned authorization-model store (CHECKLIST §12.3).
-- Canonical deploy artifact for `wrangler d1 migrations apply`. MUST stay in sync with `D1_MODELS_SCHEMA` in
-- core/store/model-d1.ts (the constant the test shim applies); the two are intentionally identical.
--
-- Each row is one immutable model VERSION: `id` is a zero-padded `seq` (so lexicographic order == creation
-- order); `seq` is the monotonic counter (`MAX(seq)+1` per store on write); `model_json` is the OpenFGA JSON
-- model TEXT, re-hydrated on read by parseOpenFgaModel (core/model/parse.ts). store_id LEADS the PK so version
-- sequences are independent per tenant (§13).

CREATE TABLE IF NOT EXISTS models (
  store_id TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  model_json TEXT NOT NULL,
  PRIMARY KEY (store_id, id)
);
CREATE INDEX IF NOT EXISTS models_seq ON models (store_id, seq);
