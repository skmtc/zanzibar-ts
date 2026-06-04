// Eval trace (CHECKLIST §6) — the resolution path behind a flag. Invaluable for triaging differential
// mismatches (replay a disagreeing check and read exactly which relations resolved, where the memo hit,
// where a cycle fenced) and for measuring memoization effectiveness. Off by default; a `Tracer` is
// passed via `createEngine({ tracer })`. Recording is side-effect-only — it never changes a result.

export type TraceKind =
  | 'resolve' // a freshly-computed (object, relation, subject) sub-check
  | 'memo-hit' // the sub-check was already resolved this query (memo returned it)
  | 'cycle'; // the sub-check was in progress (cycle) → fenced to false

export interface TraceEvent {
  readonly object: string; // serialized object ref
  readonly relation: string;
  readonly subject: string; // serialized subject
  readonly depth: number; // computed/userset hops from the top-level query
  readonly kind: TraceKind;
  readonly result: boolean;
}

export interface Tracer {
  record(event: TraceEvent): void;
}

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

/** A `Tracer` that keeps the ordered event list and derives stats. */
export class CollectingTracer implements Tracer {
  readonly events: TraceEvent[] = [];

  record(event: TraceEvent): void {
    this.events.push(event);
  }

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
