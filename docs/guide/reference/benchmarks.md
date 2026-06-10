# Reference: benchmarks & bundle size

The numbers behind the README's performance claims, with the exact commands to reproduce them.
They are **indicative baselines, not asserted gates** — re-measure on your own hardware and models
(the repo's CI gate for evaluation cost is a budget test, not these wall-clock numbers).

Measured 2026-06-10 on an Apple M1 Max, Node v24.16.0.

## Check / list latency (in-process, in-memory store)

`pnpm bench` (vitest bench over `packages/core/bench/eval.bench.ts`):

| Scenario | mean | throughput |
| --- | --- | --- |
| `check` — direct grant (allow) | ~2.7 µs | ~372k ops/s |
| `check` — direct miss (deny) | ~2.9 µs | ~350k ops/s |
| `check` — 5-deep computed cascade | ~7.8 µs | ~129k ops/s |
| `check` — union-of-8 fan-out (last branch grants) | ~17 µs | ~58k ops/s |
| `listObjects` — 50 candidate objects | ~125 µs | ~8.0k ops/s |

The shape to take away: a check costs **single-digit microseconds**, scaling with the number of
rewrite hops the model forces it to walk — not a network round-trip. `listObjects` is roughly "a
check per candidate object", so prefer it once per request over looping `check`.

On a **persistent store (D1)** the evaluator cost is unchanged but each resolution step that misses
the request cache pays a query — latency is then dominated by the store, not the engine. The
[consistency mode](../concepts/consistency.md) you choose sets the floor (replica vs primary).

## Bundle size (edge deploys)

Measured with esbuild (`--bundle --format=esm --platform=neutral --minify`):

| Entry | minified | gzip |
| --- | --- | --- |
| `@zanzibar-ts/core/engine` — the evaluator + in-memory store (what a check-only import tree-shakes toward) | ~28 KB | ~8 KB |
| `@zanzibar-ts/core` (`mod.ts`) — the full curated surface: engine + typed builder + OpenFGA JSON parsing + D1 stores + explain | ~49 KB | ~14 KB |
| The reference Worker (`pnpm bundle:worker`, HTTP shell, unminified) | ~96 KB raw | ~22 KB |

Your application bundle lands between the first two rows depending on what you import — a bundler
tree-shakes the unused surface. `@zanzibar-ts/dsl` is deliberately **excluded** from all of this:
it pulls the OpenFGA syntax-transformer + SDK and is a build-time tool, never an edge dependency.

## Reproduce

```sh
pnpm bench                                # latency microbenchmarks (vitest bench)
pnpm bundle:worker                        # the reference Worker bundle
npx esbuild packages/core/engine.ts --bundle --format=esm --platform=neutral --minify \
  --outfile=/tmp/zts-engine.min.js        # engine-only size; gzip it to taste
```
