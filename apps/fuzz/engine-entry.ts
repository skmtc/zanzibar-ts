// §9.20 — the bundle entry for coverage-guided fuzzing (docs/08 §4.3). Re-exports the surfaces Jazzer.js
// drives: model VALIDATION (`buildModel`), the tuple/subject PARSERS, and the EVALUATOR (`createEngine`).
// `deno task bundle:fuzz` bundles this to `fuzz/engine.mjs` (browser/ESM, no Deno globals) so the Node
// libFuzzer harness imports the SAME code that ships — fuzzing the artifact, not a reimplementation.

export { buildModel } from '@zanzibar-ts/core/model/build';
export { createEngine } from '@zanzibar-ts/core/engine';
export { parseObjectRef, parseSubject, parseTuple } from '@zanzibar-ts/core/tuple/tuple';
