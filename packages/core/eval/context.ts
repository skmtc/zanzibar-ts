// Shared evaluation context (CHECKLIST §3.5/§3.6). Carries the built model + the tuple store the
// resolvers read through, plus the depth cap. Per-query mutable state (memo, depth counter) is NOT
// here — it is created fresh per top-level call so nothing leaks between queries.

import type { Model } from '#model/types.ts';
import type { TupleStore } from '#store/types.ts';
import type { Tracer } from '#eval/trace.ts';
import type { CelContext } from '#eval/cel/cel.ts';

/** OpenFGA's documented default resolution depth. Hops beyond it are fenced (`max_depth_exceeded`). */
export const DEFAULT_MAX_DEPTH = 25;

/**
 * Max resolutions one top-level query may perform before it is fenced (`max_depth_exceeded`).
 *
 * The depth cap bounds how DEEP a single path goes; it does not bound HOW MANY paths are walked. Cycle
 * soundness (§9.3a) suppresses memoization for every node whose subtree touches an open cycle, so a cyclic
 * tuple graph re-explores subtrees and grows 2^k in the cycle length — measured at ~4·10^5 resolutions for
 * k=18 and ~2.9s of pinned CPU, with the depth cap alone allowing ~5·10^7. This is the shape-independent
 * floor under that.
 *
 * Sized far above any legitimate query: the perf gate (G6) holds real checks under 50 steps each and the
 * deepest curated case resolves in ≤21, so this leaves ~5000× headroom while still bounding a request.
 */
export const DEFAULT_MAX_STEPS = 100_000;

export interface EvalCtx {
  readonly model: Model;
  readonly store: TupleStore;
  /** Max computed/userset/TTU hops before the resolution is fenced. Defaults to {@link DEFAULT_MAX_DEPTH}. */
  readonly maxDepth: number;
  /** Max resolutions per top-level query before it is fenced. Defaults to {@link DEFAULT_MAX_STEPS}. */
  readonly maxSteps: number;
  /** Optional resolution-path recorder (CHECKLIST §6); off by default. */
  readonly tracer?: Tracer;
  /** The per-request CEL context (§15.5): parameter values the direct-leaf condition is evaluated against.
   * Absent for an unconditioned query (the common path). Merged OVER a tuple's write-time baked context. */
  readonly context?: CelContext;
}
