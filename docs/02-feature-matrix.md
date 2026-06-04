# Phase 0 — Common-Core Feature Matrix

The contract for the **cross-engine conformance corpus**: the exact set of constructs the corpus
is allowed to use, each with (a) its OpenFGA surface form, (b) its **internal normalized IR**, and
(c) its **SpiceDB translation** for the secondary oracle.

Rule of thumb: **the corpus may only use IN-SCOPE constructs.** Anything in §4 (fenced) or §5
(divergences) is tested against our impl + at most one engine, never across all three.

Conventions used below: `user`, `group`, `folder`, `document` are example types. `U`, `G` are
subjects. OpenFGA DSL is `schema 1.1`. SpiceDB is `zed` schema.

---

## 1. The internal normalized IR

Every relation, after ingest, becomes:

```
RelationDef {
  name:            string
  assignableTypes: TypeRestriction[]   // the STORABLE part (SpiceDB "relation"); may be empty
  rewrite:         RewriteExpr         // the COMPUTED part  (SpiceDB "permission")
}

TypeRestriction =
  | { type }                           //  [user]            direct object of a type
  | { type, relation }                 //  [group#member]    userset (subject-relation)
  | { type, wildcard: true }           //  [user:*]          typed public wildcard

RewriteExpr =
  | This                               //  resolve assignableTypes tuples directly
  | ComputedUserset { relation }       //  follow another relation on the same object
  | TupleToUserset { tupleset, computedRelation }
  | Union        { children: RewriteExpr[] }
  | Intersection { children: RewriteExpr[] }
  | Exclusion    { base: RewriteExpr, subtract: RewriteExpr }
```

Key invariant (the SpiceDB-style split, reconstructed internally):

- `assignableTypes` non-empty  ⇒ there is a storable relation, and `rewrite` includes `This`.
- `assignableTypes` empty       ⇒ purely computed (SpiceDB `permission`); tuples may **not** be
  written to it.

This single normalization is what lets one OpenFGA name like `viewer: [user] or editor` map onto
SpiceDB's mandatory relation/permission separation. See §3.

---

## 2. Common core — IN SCOPE

| # | Construct | OpenFGA surface | Internal IR | SpiceDB translation |
|---|---|---|---|---|
| C1 | **Type definition** | `type document` | a namespace of `RelationDef`s | `definition document {}` |
| C2 | **Direct relation, single type** | `define viewer: [user]` | `assignableTypes:[{user}]`, `rewrite:This` | `relation viewer: user` |
| C3 | **Direct relation, multiple types** | `define viewer: [user, service]` | `assignableTypes:[{user},{service}]`, `rewrite:This` | `relation viewer: user \| service` |
| C4 | **Userset subject (subject-relation)** | `define viewer: [group#member]` | `assignableTypes:[{group, member}]`, `rewrite:This` | `relation viewer: group#member` |
| C5 | **Computed userset (alias)** | `define can_read: viewer` | `assignableTypes:[]`, `rewrite:Computed(viewer)` | `permission can_read = viewer` |
| C6 | **Union** | `define viewer: [user] or editor` | `assignableTypes:[{user}]`, `rewrite:Union[This, Computed(editor)]` | split — see §3 |
| C7 | **Intersection** | `define can_edit: editor and active` | `rewrite:Intersection[Computed(editor),Computed(active)]` | `permission can_edit = editor & active` |
| C8 | **Exclusion** | `define can_edit: editor but not banned` | `rewrite:Exclusion{base:Computed(editor),subtract:Computed(banned)}` | `permission can_edit = editor - banned` |
| C9 | **Tuple-to-userset (arrow)** | `define viewer: viewer from parent` | `rewrite:TupleToUserset{tupleset:parent, computedRelation:viewer}` | `permission viewer = parent->viewer` |
| C10 | **TTU combined with direct/union** | `define viewer: [user] or viewer from parent` | `assignableTypes:[{user}]`, `rewrite:Union[This, TTU{parent,viewer}]` | split — see §3 |
| C11 | **Nested set ops** | `define x: (a or b) and c` | nested `Union`/`Intersection` | `permission x = (a + b) & c` |

### Required API assertions the corpus must cover

| API | OpenFGA | SpiceDB | Assertion shape |
|---|---|---|---|
| **Check** | `Check` | `CheckPermission` | `(subject, object, relation) → bool` |
| **Expand** | `Expand` | `ExpandPermissionTree` | canonicalized userset tree (order-independent) |
| **ListObjects** | `ListObjects` | `LookupResources` | set of object ids (sorted) |

---

## 3. The blended→split translation rule (the part with real logic)

OpenFGA lets one relation be **both** directly-assignable **and** computed (C6, C10). SpiceDB
forbids this — a name is either a `relation` (storable) or a `permission` (computed). The translator
must split, and the **canonical name stays on the permission** because other relations reference the
full computed meaning.

**Example — OpenFGA C6 `define viewer: [user] or editor`:**

```
# OpenFGA (one name, blended)
type document
  relations
    define editor: [user]
    define viewer: [user] or editor
```

```
# SpiceDB (split: synthetic relation + canonical permission)
definition document {
    relation editor: user
    relation viewer_assigned: user        # synthetic, holds the [user] tuples
    permission viewer = viewer_assigned + editor
}
```

**Translator rules:**

1. A relation whose IR has **both** non-empty `assignableTypes` **and** a `rewrite` beyond bare
   `This` is *blended* → split into:
   - a synthetic SpiceDB `relation <name>_assigned: <types>` carrying the direct tuples, and
   - a SpiceDB `permission <name> = <name>_assigned <op> …` keeping the canonical name.
2. **Tuple remapping (critical):** when the SpiceDB driver writes a tuple OpenFGA would put on the
   blended `<name>`, it must redirect it to `<name>_assigned`. The driver's `writeTuples` owns this
   remap; get it wrong and the two oracles silently disagree.
3. A relation that is **purely** `This` (only `assignableTypes`, no extra rewrite) → plain SpiceDB
   `relation` (C2–C4). No split, no remap.
4. A relation that is **purely computed** (empty `assignableTypes`) → plain SpiceDB `permission`
   (C5, C7–C9). No synthetic relation.

This split logic lives only in the SpiceDB driver/translator. Our own engine never splits names —
it carries the `{assignableTypes, rewrite}` pair on the single canonical name.

---

## 4. Fenced — engine-specific, OUT of the common core

Tested against our impl **+ at most one engine**, never cross-three. Excluded from the portable corpus.

| Feature | Where it lives | Why fenced |
|---|---|---|
| **Conditions / Caveats (CEL)** | OpenFGA conditions; SpiceDB caveats | Different surfaces & evaluation; not portable |
| **Consistency / zedtokens** | SpiceDB snapshot reads | OpenFGA has no client-visible token; untestable cross-engine |
| **Model versioning** | OpenFGA immutable model IDs vs SpiceDB in-place schema | Changes how `loadModel` even works |
| **ListUsers / LookupSubjects** | both, but different completeness & wildcard handling | Defer until common-core Check/Expand/ListObjects is solid |
| **Watch / changefeed** | both, different semantics | Not a pure-function assertion |

---

## 5. Known semantic divergences — NORMALIZE or EXCLUDE

Real by-design differences. The normalization layer must either canonicalize these or the corpus
must avoid them. Do **not** treat as bugs.

| Divergence | Behavior | Decision |
|---|---|---|
| **Missing type/relation** | OpenFGA may validate-error; SpiceDB may error differently | Normalize error→category; corpus avoids invalid refs in positive cases |
| **Error vs `false`** | unresolvable relation: one throws, one returns `false` | Normalizer maps to a tri-state `{true,false,error}`; assert on that |
| **Cycle handling** | different cycle detection / results on self-referential models | EXCLUDE cyclic models from common core; test cycles per-engine |
| **Max-depth** | different default depth limits | Corpus stays well under the smaller limit; deep-recursion tested per-engine |
| **Wildcard × exclusion** | `[user:*] but not X` edge semantics differ | EXCLUDE from common core; fence as engine-specific |
| **Set ordering** | Expand/ListObjects return order differs | Normalize: sort sets, canonicalize expand trees before compare |
| **Duplicate / idempotent writes** | re-writing an identical tuple differs (error vs no-op) | Driver normalizes writes to idempotent upsert semantics |
| **Expand tree shape** | OpenFGA `Expand` and SpiceDB `ExpandPermissionTree` produce structurally different trees (computed-userset / TTU nesting) | Structural-tree compare only among **ours / reference / OpenFGA**; SpiceDB compared by **flattened resolved-set** (decision 2026-06-04) |
| **ListObjects result limit** | both engines cap/paginate results (OpenFGA `ListObjectsMaxResults`); completeness + order differ near the cap | Corpus result sets stay well under the smaller cap; normalize by sort. Large-result cases fenced |

---

## 6. v1 cut line (resolved 2026-06-04)

**Confirmed: C1–C8 first.** To prove the harness fastest, the **first** cross-engine pass uses
**C1–C8** (types, direct, multi-type, userset subjects, computed userset, union, intersection,
exclusion). **C9–C11** (tuple-to-userset + nesting) come in immediately after the harness +
blended-split translator are proven on the simpler set, because TTU is where translation and
resolution bugs concentrate.
