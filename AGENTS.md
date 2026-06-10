# AGENTS.md

Orientation for AI agents — both those **using** `@zanzibar-ts/core` in an app and those **working on** this
repo. (Conventions per [agents.md](https://agents.md).) The human entry point is
[`README.md`](README.md); this file adds the context an agent needs to be productive and not violate
the project's invariants.

`@zanzibar-ts/core` is a TypeScript-native, Zanzibar-style **relationship-based authorization** (ReBAC)
engine. It runs in-process (a check is a ~µs function call) and bundles small for Cloudflare Workers
/ the edge.

---

## If you are USING `@zanzibar-ts/core` (building an app)

Start at the [README quickstart](README.md), then the [recipes](docs/guide/recipes/) and
[concepts](docs/guide/concepts/). **Every ` ```ts ` block in the docs is executed in CI**
(`pnpm test:doc`), so copy them verbatim — they are verified-correct, not illustrative.

Author models with the typed builder `defineModel` (from `@zanzibar-ts/core/model`) — `tsc` then checks your
queries against the schema. Decisions come back as a `Result` value (`{ ok: true, value }` /
`{ ok: false, error }`).

**Gotchas you will get wrong without reading
[limits & gotchas](docs/guide/concepts/limits-and-gotchas.md):**

- A tuple's `condition` only fires if the relation **declares** it via `t.with(...)`. Write a
  conditioned tuple to an unconditioned relation and the condition is **silently ignored**.
- **Reads return a `Result`; `write`/`delete` THROW** (`EvalError`, synchronously) on a malformed
  tuple. They are not symmetric. See the [error reference](docs/guide/reference/errors.md) for all
  nine `ErrorCategory`s.
- A relation's subject form is **exact**: `[user:*]` accepts only the wildcard, `[group#member]`
  only the userset, `[user]` only a concrete user.
- The CEL condition subset is **bounded** — no member access (`request.x`), macros, regex, or
  `in`/lists/maps. Out-of-subset is rejected at model-build time.
- `listUsers` v1 enumerates concrete users of one type only; narrowing a model **silently orphans**
  tuples at read time. No Watch/changefeed; consistency is a freshness floor, not a snapshot.

Need to know _why_ a decision happened? Use `engine.explain(request)` → a structured
why-allowed/why-denied (decision + the ordered resolution path), and `formatExplanation(...)` to
render it.

---

## If you are WORKING ON this repo

### The gate — run before every commit

| Command                                              | What it is                                                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm verify`                                        | **everyday gate**: fmt-check (oxfmt) · lint (oxlint) · type-check (tsc) · all tests · `test:doc` (every doc example) · runs `apps/examples/quickstart.ts`. No Docker. |
| `pnpm run ci`                                        | full fast lane: `verify` + shuffle + the honest-oracle **boundary** check + `publish:dry` + coverage gates.                                                           |
| `pnpm test:differential`                             | the live **five-way** differential vs real OpenFGA + SpiceDB. `pnpm oracles:up` first (Docker), `oracles:down` after. Docker works here — run it freely.              |
| `pnpm bundle:worker` · `pnpm example` · `pnpm bench` | build the Worker bundle · run the example · benchmarks.                                                                                                               |

Always get `pnpm verify` green before committing.

### Architecture invariants — do NOT violate

- **Honest-oracle boundary:** nothing under `packages/conformance/` may import `@zanzibar-ts/core` (a CI grep,
  `pnpm check:boundary`, enforces it). The only `core → conformance` bridge is the
  **ours-driver** (tests only). The reference / datalog / openfga / spicedb oracles are independent
  on purpose.
- **OpenFGA is canonical.** On a common-core disagreement, match OpenFGA; a model it rejects is out
  of the common core.
- **Cycle soundness (§9.3a):** memoize a resolution only when it did not depend on a still-open
  cycle (`lowlink ≥ depth`). Keep `packages/core/eval/check.ts` and the reference's
  `packages/conformance/.../evaluate.ts` in lockstep.
- **Expand is shallow** (OpenFGA-shaped). **No barrels.** Use the `#` subpath-import alias within a
  package; the per-path `exports` map in each `package.json` is the public surface — a new
  cross-package module needs an `exports` entry.
- **Fenced classes** (cyclic schema/data, wildcard×exclusion, model-evolution narrowing) are
  by-design SpiceDB divergences — validated by the offline three-way + from-spec truth tables, not
  the SpiceDB leg.

### House rules

- **No `any`. No `as` casts in production** (reserve `as` for tests; narrow via guards / runtime
  checks).
- **Dispatch unions/`Result`s with `ts-pattern`** — `match(x).with(...).exhaustive()`, not
  `switch`/`if`-chains.
- **pnpm workspace monorepo**, `@zanzibar-ts/*` scope, `#` subpath imports within a package, **no barrels** (except the one
  sanctioned `packages/core/mod.ts` front door).
- **Commits:** no `Co-Authored-By: Claude` trailer. Commit after each session/item with the gate
  green; **do not push unless asked.**
- **Never edit or deploy the read-only reference clones** — `../openfga`, `../spicedb`,
  `../openfga-language` (gitignored siblings; the test oracles).

### Where things live

```
packages/model/        @zanzibar-ts/model       — shared vocab (OpenFGA JSON types, expand-tree, error categories)
packages/core/         @zanzibar-ts/core        — the engine (mod.ts is the curated front door)
packages/conformance/  @zanzibar-ts/conformance — honest-oracle harness; MUST NOT import @zanzibar-ts/core
packages/dsl/          @zanzibar-ts/dsl         — opt-in OpenFGA-DSL → model bridge (never in the core bundle)
packages/testkit/      @zanzibar-ts/testkit     — function-style asserts over node:assert (published)
apps/worker/           Cloudflare Worker (HTTP over the engine + D1); bundled via esbuild;
                       owns the D1 deploy SQL (migrations/)
apps/fuzz/             Jazzer.js/libFuzzer project (fuzzes the bundled engine artifact)
apps/examples/         runnable example app (pnpm example) + the generated doc-tests
docs/NN-*.md  the internal DESIGN NOTEBOOK (how the engine was built) — not user docs
docs/guide/   the USER docs (tutorial/how-to/concepts/reference/deploy)
```

### Session handoff & live tracker

The line-by-line phase tracker (`CHECKLIST.md`) and the session handoff (`RESUME.md`) live in the
**parent** directory `../` (`zanzibar-root/`), **outside this git repo and intentionally
uncommitted**. Read `../RESUME.md` first — it has the current state, the next-step options, and the
full rationale behind the invariants above.

### Publishing

Releases ship from CI, **automatically on a version bump reaching `main`** (a registry probe on
every push; `workflow_dispatch` as manual override): the `release` workflow re-runs the full gate
**including the live five-way differential**, then publishes the four packages in dependency order
**model → testkit → core → dsl** via npm **trusted publishing** (OIDC + auto-provenance; no stored
tokens; idempotent — already-published versions are skipped). `@zanzibar-ts/conformance` is
internal and never published. One-time bootstrap (npm org, manual first publish, trusted-publisher
config, repo public) is in CONTRIBUTING "Releasing". `pnpm publish:dry` validates the publishable
surface (publishConfig maps `exports` to `dist/`) without publishing — each publishable package's
script also packs a tarball and runs **publint `--strict` + attw `--profile esm-only`** against it.
