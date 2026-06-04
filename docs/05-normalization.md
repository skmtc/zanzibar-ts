# Phase 0 — Normalization, equivalence & error taxonomy

The equivalence relation the differential runner uses to decide whether two engines *agree*. Defined
up front (matrix §5) so divergences are reconciled or excluded by rule, never ad hoc. Modules:
`conformance/normalize/` — `order.ts`, `expand.ts`, `compare.ts`, `errors.ts`. This is `CHECKLIST §0.4`.

---

## 1. Tri-state

Every assertion result is `true | false | error` (`docs/03 §4`). A driver returns `EngineResult<T>`
(`{ok:true,value}` | `{ok:false,error:ErrorCategory}`); `toCheckTriState` collapses it:
`ok→value?'true':'false'`, `error→'error'`. Comparison is **at the tri-state level** — an `error` on
both sides agrees *regardless of category*. The category is diagnostic (for triage); goldens assert
only the tri-state (the IR encodes `error` without a category).

## 2. Total order & id sets (`order.ts`)

- `compareStrings` — deterministic **code-unit** order (not `localeCompare`, which is locale-dependent).
- `sortUnique` — dedupe + sort; the canonical form of any id/subject set.
- `idSetsEqual` — set equality after canonicalization.

**ListObjects result-limit policy (matrix §5):** both engines cap/paginate (`ListObjectsMaxResults`).
Corpus result sets must stay **well under the smaller cap**; near-cap cases are fenced. We compare
sets, not order.

## 3. Expand trees (`expand.ts`)

- `canonicalizeExpandTree` — recursively: sort `leaf.users`; order `union`/`intersection` children by
  a stable structural key; **`exclusion` stays ordered** (`base` ≠ `subtract`); recurse through
  `computed`/`ttu`.
- `expandTreesEqual` — equality of canonical forms (structural compare).
- `flattenExpandTree` — evaluates the set algebra (∪ / ∩ / `base \ subtract`) to the resolved, sorted
  subject set. This is the comparable form for `flattened`-mode engines and the cross-check that
  `flatten(expand) == { s : check(s) }` (CHECKLIST 3.6b).

## 4. Comparison (`compare.ts`)

`compareCheck`, `compareListObjects`, `compareExpand` each return `Comparison` (`{equal:true}` |
`{equal:false,reason}`). Rules: both-error ⇒ equal; both-ok ⇒ value equality; mixed ⇒ unequal.
`compareExpand` consults `expandMode` (driver doc §5):

| pair | compare |
|---|---|
| structural ↔ structural | `expandTreesEqual` |
| any with a `flattened` side | `flattenExpandTree` both → `idSetsEqual` |

## 5. The cross-compare gate & excluded divergences

`isCrossComparable(fenced)` ⇒ a fenced case is **not** cross-compared (runs against ≤1 engine).
Excluded/fenced divergences — do **not** treat as bugs (matrix §4 fenced, §5 excluded):

| divergence | handling |
|---|---|
| error vs `false` | tri-state collapses categories; compare tri-state |
| set ordering | `sortUnique` before compare |
| expand-tree shape (SpiceDB) | `flattened` set compare, not structural |
| listObjects result limit | corpus under cap; near-cap fenced |
| cycle / max-depth | excluded from common core; tested per-engine |
| wildcard × exclusion | fenced; engine-specific |
| conditions, consistency, model-versioning, list-users, watch | fenced (matrix §4) |

## 6. Error taxonomy (`errors.ts`)

Closed `ErrorCategory` enum mirroring OpenFGA's surface: `validation` · `type_not_found` ·
`relation_not_found` · `invalid_tuple` · `max_depth_exceeded` · `cycle_detected` · `unsupported` ·
`internal`. Each driver maps its raw error → one category (Phase 1+). The category never affects
tri-state agreement; it's recorded for triage and asserted only against the canonical engine in
golden mode.
