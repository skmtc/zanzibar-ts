# ListUsers (Phase 14)

`listObjects` answers "which objects can this subject access?". **`listUsers` is its mirror**: "which users
have this relation to this object?" — given `(object, relation, userType)`, return the users of `userType` that
hold the relation. It rounds out the read API (Check · Expand · ListObjects · ListUsers) and is, like
listObjects, **definitional**:

> `listUsers(object, relation, userType) == { s : userType subject in the store, check(object, relation, s) }`

Candidate-then-check, the same brute-force shape as listObjects — so `ours == reference` is exact by
construction, and the property test is the same kind of definitional cross-check.

---

## Semantics

- **Candidate set:** the distinct **direct** subjects of `userType` that appear anywhere in the store (a new
  store accessor `directSubjectsOfType`, the subject-side mirror of `objectsOfType`). A user with no tuple
  connection cannot hold any relation (absent wildcards), so this candidate set is complete for the scope
  below.
- **Admission:** a candidate `s` is returned iff `check(object, relation, s)` resolves true — reusing the
  evaluator unchanged. The result is the sorted, de-duplicated set of serialized subjects (`user:anne`, …).
- Indirect grants work for free: `user:anne` reaching `document:readme#viewer` via `group:eng#member` is a
  *direct* subject of the `group:eng#member` membership tuple, so she is a candidate, and `check` admits her.

## Scope (v1) — direct users only

ListUsers returns **concrete users of a single type**. Two OpenFGA features are deliberately out of scope,
consistent with the existing fences (matrix §5):

- **Userset results.** OpenFGA's `user_filters` can request usersets (e.g. return `group:eng#member` itself).
  We return concrete users, not usersets — so the candidate set is direct subjects only.
- **Wildcard results.** A `user:*` grant means "every user" — a *co-finite* set our finite enumeration cannot
  represent (the same limitation the §9.19 from-spec oracle hit). Models reaching the target relation through a
  wildcard are **fenced** from listUsers, validated by the offline/live differential elsewhere.

These keep listUsers within the same common core as the rest of the engine; widening to userset/wildcard
filters is a later step alongside the broader wildcard work.

## Layering (mirrors listObjects exactly)

- **Store:** `directSubjectsOfType(type)` on `TupleStore` (memory + D1; the subject-side analogue of
  `objectsOfType`), and `subjectsOfType` on the reference oracle's store. The reference interprets it
  independently — the honest-oracle boundary holds.
- **Evaluator:** `core/eval/list-users.ts` (ours) + `listUsers` in the reference `evaluate.ts`, each a
  candidate-then-`check` loop with fresh per-candidate query state (no shared memo/cycle bookkeeping).
- **Engine + drivers + corpus (later slices):** `Engine.listUsers`; the driver interface + the openfga driver
  (OpenFGA has a native `ListUsers` endpoint to differential against) + re-enabling the corpus
  `listUsersAssertions` that were dropped at import; the Worker `/stores/:storeId/list-users` route.

## Build slices

- **A — core semantics, offline-verified:** the store accessor (all impls + contract + differential), both
  evaluators, and an offline property test (`ours.listUsers == reference.listUsers` AND `== { s : check(s) }`).
- **B — differential + corpus:** driver interface + openfga/reference/ours drivers + the live five-way leg +
  re-enabled `listUsersAssertions`.
- **C — product surface:** `Engine.listUsers` + Worker `/stores/:storeId/list-users` + real-D1 smoke.
