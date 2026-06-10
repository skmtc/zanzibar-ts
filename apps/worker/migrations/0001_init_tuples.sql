-- D1 migration 0001 — the relationship-tuple store (CHECKLIST §3.3 D1 step).
-- Canonical deploy artifact for `wrangler d1 migrations apply`. MUST stay in sync with `D1_SCHEMA` in
-- core/store/d1.ts (the constant the test shim applies); the two are intentionally identical.
--
-- The full-tuple PRIMARY KEY gives idempotent writes (INSERT OR IGNORE) AND is the forward index
-- (its prefix store_id,object_type,object_id,relation answers subjectsFor). The Subject union is encoded with
-- EMPTY-STRING sentinels (never NULL) so the PK dedupes wildcard/userset rows (SQLite treats NULLs as
-- distinct under UNIQUE/PK). store_id LEADS the PK + both indexes so many tenants share one table (§13).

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
