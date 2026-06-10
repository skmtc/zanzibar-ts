# `fuzz/` — coverage-guided fuzzing (CHECKLIST §9.20, blind spot B5/B6)

Coverage-guided (libFuzzer via [Jazzer.js](https://github.com/CodeIntelligenceTesting/jazzer.js)) fuzzing of the
`@zanzibar-ts/core` **bundle**. This complements the project's generative property fuzzing (fast-check, §8.x): those
sample the input space randomly; libFuzzer **evolves inputs from coverage feedback**, reaching deep parser /
builder / evaluator states random generation rarely hits — and it hunts a different bug class (**crashes,
hangs, stack overflow, OOM** — i.e. robustness / DoS) rather than correctness divergences.

This is an **isolated Node project** — deliberately NOT part of the Deno workspace (`fuzz/` is excluded in the
root `deno.json`). It fuzzes `engine.mjs`, the same code that ships, bundled from `fuzz/engine-entry.ts`.

## Run

```sh
deno task bundle:fuzz          # from zanzibar-ts/ — (re)build fuzz/engine.mjs from @zanzibar-ts/core
cd fuzz && npm install         # once — pulls Jazzer.js + its libFuzzer binary
npm run fuzz:build-model       # validation: deep-nesting / stack safety
npm run fuzz:parse             # tuple/subject parsers on arbitrary strings
npm run fuzz:evaluator         # check/listObjects on adversarial tuples + queries
```

Each target runs `-max_total_time=30`s by default; raise it (or drop `corpus/<target>/`) for a deeper run. A
crash is written to `crash-<hash>` (gitignored) — minimise with `jazzer <target> <crash-file>`.

## Invariants asserted

| target        | surface                                          | invariant                                                                                      |
| ------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `build-model` | `buildModel`                                     | total — returns a `Result` for any structurally-shaped model; never throws / overflows / hangs |
| `parse`       | `parseSubject` / `parseObjectRef` / `parseTuple` | total — returns a `Result` for any string; never throws                                        |
| `evaluator`   | `createEngine().check` / `.listObjects`          | returns an `Outcome` and TERMINATES for any tuples + query                                     |

## Findings

- **§9.20a (FOUND + FIXED):** `buildModel` recursed unbounded over the rewrite tree, so a deeply-nested model
  **stack-overflowed the builder** (`RangeError`) — a denial-of-service vector at model load. Fixed in
  `core/model/build.ts` with a depth-bounded pre-check (`MAX_REWRITE_DEPTH = 256`) that rejects over-deep
  models with a `validation` error instead of crashing. Regression: `core/model/build.test.ts` (§9.20).
  After the fix: build-model 58k runs, parse 1.5M runs, evaluator 706k runs — **no crashes**.
