# Phase 0 — Test-edge loader (sketch)

How a corpus document becomes validated IR. The loader is the **only** place DSL is parsed; every
driver downstream sees JSON (`docs/03 §2`). Implemented in Phase 1 (it needs `@openfga/syntax-transformer`
and the live server for the round-trip). This is `CHECKLIST §0.5`/§1.2.

---

## Pipeline

```
corpus doc (YAML / TS)
   │  parse
   ▼
TestSuite (IR)            model is { dsl } or { json }
   │  lower: for each { dsl } stage, transformDSLToJSON via @openfga/syntax-transformer → { json }
   ▼
TestSuite (all { json })
   │  validateSuite  (conformance/ir/validate.ts — structural rules, docs/03 §7)
   ▼
validated IR  ──►  runner / drivers
```

## Lowering contract

- `{ json }` models pass through untouched.
- `{ dsl }` models are lowered to `{ json }` **before** validation; the original DSL is discarded.
- The C1–C8 JSON in `conformance/fixtures/common-core.ts` is the **canonical target**: lowering a
  given construct's DSL must reproduce that JSON (the per-construct equivalence tests, Phase 1).

## Round-trip fidelity (the parser-fidelity linchpin — Issue P2)

Lowering alone isn't enough; we must prove the lowered JSON is what OpenFGA actually ingests. In
Phase 1 the loader (in test mode) writes the JSON to the live server, `ReadAuthorizationModel`s it
back, and asserts equality modulo server-assigned ids. This is what justifies keeping OpenFGA's parser
instead of writing our own (`01-strategy §7`).

## Inputs

- **Imported** corpus: `consolidated_1_1_tests.yaml` shape → IR (mostly `{ dsl }` today).
- **Curated / edge**: authored directly as IR (either model form).
- **Generated**: emitted as `{ json }` (the generator builds JSON models directly — no DSL hop).
