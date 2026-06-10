// Driver interface (CHECKLIST §0.3, docs/04-driver-interface.md). The uniform contract every
// engine/oracle implements so the runner is engine-agnostic: reference-driver, openfga-driver,
// ours-driver (the one allowed core→conformance bridge), and later spicedb-driver.
//
// Lives in conformance; honest-oracle boundary applies (no import of @zanzibar-ts/core).

import type { ExpandTree, OpenFgaJsonModel, SubjectString, Tuple } from '#ir/types.ts';
import type { ErrorCategory } from '#normalize/errors.ts';

/** Every engine call yields either a normalized value or a normalized error category. */
export type EngineResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ErrorCategory };

/** The per-request CEL context (§15): parameter values + ephemeral contextual tuples a read evaluates
 * conditions against. Both optional — absent for an unconditioned (ReBAC) query. */
export interface RequestContext {
  readonly context?: Record<string, unknown>;
  readonly contextualTuples?: readonly Tuple[];
}

export interface CheckRequest extends RequestContext {
  readonly object: string;
  readonly relation: string;
  readonly user: SubjectString;
}

export interface ExpandRequest {
  readonly object: string;
  readonly relation: string;
}

export interface ListObjectsRequest extends RequestContext {
  readonly user: SubjectString;
  readonly type: string;
  readonly relation: string;
}

export interface ListUsersRequest extends RequestContext {
  readonly object: string;
  readonly relation: string;
  /** The subject type to enumerate (concrete users; §14). */
  readonly userType: string;
}

/**
 * How a driver's `expand` may be compared (matrix §5 expand-tree divergence):
 * - `structural` — full canonicalized tree compare (ours, reference, OpenFGA).
 * - `flattened`  — the engine can't produce a comparable tree; it returns its result as a single
 *   `{ kind: 'leaf', users }` node and the runner compares by flattened resolved-set only (SpiceDB).
 */
export type ExpandMode = 'structural' | 'flattened';

/**
 * Lifecycle contract (the runner orchestrates; see docs/04):
 * - `loadModel` + `writeTuples` build per-case state. Within one case, stages are **additive**:
 *   `writeTuples` is called once per stage and `reset` is NOT called between stages.
 * - `swapModel` replaces the active model MID-CASE while KEEPING the stored tuples — model evolution
 *   (matrix §8.8): a later stage may narrow/replace the model, and tuples orphaned by the new type
 *   restrictions are ignored at query time, matching OpenFGA. The runner calls it only when a stage's
 *   model differs from the previously-applied one.
 * - `reset` clears all case state; the runner calls it **between cases** so nothing leaks.
 * - All methods are async (engines may be network-backed) and never throw for *evaluation* errors —
 *   those surface as `EngineResult.error`. They may reject only for genuine transport/setup failures.
 */
export interface Driver {
  readonly name: string;
  readonly expandMode: ExpandMode;
  loadModel(model: OpenFgaJsonModel): Promise<void>;
  /** Replace the model mid-case, keeping stored tuples (model evolution; matrix §8.8). */
  swapModel(model: OpenFgaJsonModel): Promise<void>;
  writeTuples(tuples: readonly Tuple[]): Promise<void>;
  check(request: CheckRequest): Promise<EngineResult<boolean>>;
  /** `flattened`-mode drivers return the resolved set packed as a single leaf node. */
  expand(request: ExpandRequest): Promise<EngineResult<ExpandTree>>;
  /** Object ids, returned **sorted** (driver-agnostic ordering). */
  listObjects(request: ListObjectsRequest): Promise<EngineResult<readonly string[]>>;
  /** The reverse of listObjects (§14): the concrete users of `userType` holding the relation, **sorted**.
   * Optional — only the drivers in the listUsers differential implement it (reference / ours / openfga);
   * datalog + spicedb are not part of that leg. */
  listUsers?(request: ListUsersRequest): Promise<EngineResult<readonly string[]>>;
  reset(): Promise<void>;
}
