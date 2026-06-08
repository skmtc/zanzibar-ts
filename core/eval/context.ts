// Shared evaluation context (CHECKLIST §3.5/§3.6). Carries the built model + the tuple store the
// resolvers read through, plus the depth cap. Per-query mutable state (memo, depth counter) is NOT
// here — it is created fresh per top-level call so nothing leaks between queries.

import type { Model } from '@/model/types.ts';
import type { TupleStore } from '@/store/types.ts';
import type { Tracer } from '@/eval/trace.ts';
import type { CelContext } from '@/eval/cel/cel.ts';

/** OpenFGA's documented default resolution depth. Hops beyond it are fenced (`max_depth_exceeded`). */
export const DEFAULT_MAX_DEPTH = 25;

export interface EvalCtx {
  readonly model: Model;
  readonly store: TupleStore;
  /** Max computed/userset/TTU hops before the resolution is fenced. Defaults to {@link DEFAULT_MAX_DEPTH}. */
  readonly maxDepth: number;
  /** Optional resolution-path recorder (CHECKLIST §6); off by default. */
  readonly tracer?: Tracer;
  /** The per-request CEL context (§15.5): parameter values the direct-leaf condition is evaluated against.
   * Absent for an unconditioned query (the common path). Merged OVER a tuple's write-time baked context. */
  readonly context?: CelContext;
}
