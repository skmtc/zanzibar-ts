// @zanzibar-ts/core — the engine package. Phases 3–6: the C1–C11 evaluator (check/expand/listObjects, incl.
// the tuple-to-userset arrow) is four-way green (ours == openfga == reference == spicedb); Phase 6
// adds an optional eval trace + memo stats and a recorded perf baseline. Modules are exported
// explicitly via this package's `package.json` `exports` map (no barrel files).
/** The published version of `@zanzibar-ts/core`. */
export const VERSION = '0.1.1';
