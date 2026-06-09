// Eval trace (CHECKLIST §6) — the resolution path behind a flag. Invaluable for triaging differential
// mismatches (replay a disagreeing check and read exactly which relations resolved, where the memo hit,
// where a cycle fenced) and for measuring memoization effectiveness. Off by default; a `Tracer` is
// passed via `createEngine({ tracer })`. Recording is side-effect-only — it never changes a result.

/** How a sub-check was resolved: freshly computed, served from the memo, or fenced by a cycle. */
export type TraceKind =
  | 'resolve' // a freshly-computed (object, relation, subject) sub-check
  | 'memo-hit' // the sub-check was already resolved this query (memo returned it)
  | 'cycle'; // the sub-check was in progress (cycle) → fenced to false

/** One recorded sub-check resolution along the evaluation path. */
export interface TraceEvent {
  /** Serialized object ref. */
  readonly object: string;
  /** The relation resolved. */
  readonly relation: string;
  /** Serialized subject. */
  readonly subject: string;
  /** Computed/userset hops from the top-level query. */
  readonly depth: number;
  /** How this sub-check was resolved. */
  readonly kind: TraceKind;
  /** The sub-check's boolean result. */
  readonly result: boolean;
}

/** Sink that receives a {@link TraceEvent} for every sub-check; wired via `createEngine({ tracer })`. */
export interface Tracer {
  /** Record one sub-check resolution. */
  record(event: TraceEvent): void;
}

/** Aggregate counters derived from a trace's events. */
export interface TraceStats {
  /** Total recorded sub-check resolutions (every resolveCheck return). */
  readonly total: number;
  /** Freshly computed sub-checks (cache misses). */
  readonly resolves: number;
  /** Memo cache hits — the secret weapon's payoff. */
  readonly memoHits: number;
  /** Cycle fences encountered. */
  readonly cycles: number;
  /** Deepest hop reached. */
  readonly maxDepth: number;
}

/** A structured "why" for a single `check` (CHECKLIST §16.5): the decision plus the ordered resolution
 * PATH the engine walked — every sub-check it evaluated, in evaluation order, each tagged with how it
 * resolved ({@link TraceKind}) and its boolean result. This is the {@link Tracer} surfaced as an
 * explanation; it is the path the engine actually recorded, NOT a reconstructed call tree (computed
 * relations resolve at the same depth, so exact parent/child edges aren't recoverable from depth alone).
 * Use {@link formatExplanation} to render it for a human. */
export interface Explanation {
  /** Serialized object ref of the top-level query. */
  readonly object: string;
  /** The relation queried. */
  readonly relation: string;
  /** Serialized subject of the top-level query. */
  readonly subject: string;
  /** The top-level decision (`true` = allow). */
  readonly decision: boolean;
  /** The ordered resolution path: every sub-check, in evaluation order. */
  readonly path: readonly TraceEvent[];
  /** Aggregate counters derived from {@link path}. */
  readonly stats: TraceStats;
}

/** Render an {@link Explanation} as a human-readable, depth-indented trace — one line per sub-check,
 * prefixed by its {@link TraceKind} and ending in its result. The first line is the top-level verdict.
 *
 * @param explanation The explanation returned by `engine.explain(...)`.
 * @returns A multi-line string suitable for logging or a debug panel.
 */
export function formatExplanation(explanation: Explanation): string {
  const verdict = explanation.decision ? 'ALLOW' : 'DENY';
  const header =
    `${verdict} ${explanation.object}#${explanation.relation} @ ${explanation.subject}`;
  const lines = explanation.path.map((e) => {
    const mark = e.kind === 'resolve' ? '·' : e.kind === 'memo-hit' ? '⟳' : '⊘';
    const indent = '  '.repeat(e.depth + 1);
    const note = e.kind === 'resolve' ? '' : ` (${e.kind})`;
    const result = e.result ? 'allow' : 'deny';
    return `${indent}${mark} ${e.object}#${e.relation} @ ${e.subject} → ${result}${note}`;
  });
  return [header, ...lines].join('\n');
}

/** A `Tracer` that keeps the ordered event list and derives stats. */
export class CollectingTracer implements Tracer {
  /** The ordered list of recorded events. */
  readonly events: TraceEvent[] = [];

  /** Append an event to {@link events}. */
  record(event: TraceEvent): void {
    this.events.push(event);
  }

  /** Counters derived from the recorded events. */
  get stats(): TraceStats {
    let resolves = 0;
    let memoHits = 0;
    let cycles = 0;
    let maxDepth = 0;
    for (const e of this.events) {
      if (e.kind === 'resolve') resolves += 1;
      else if (e.kind === 'memo-hit') memoHits += 1;
      else cycles += 1;
      if (e.depth > maxDepth) maxDepth = e.depth;
    }
    return { total: this.events.length, resolves, memoHits, cycles, maxDepth };
  }

  /** Memo hit-rate over all sub-check lookups (hits / (hits + fresh)). 0 when nothing repeated. */
  get hitRate(): number {
    const { memoHits, resolves } = this.stats;
    const lookups = memoHits + resolves;
    return lookups === 0 ? 0 : memoHits / lookups;
  }
}
