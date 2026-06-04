// Test-case IR — the neutral, declarative description of one conformance case.
// Contract: docs/03-ir-schema.md. Portable across every driver and both run-modes.
//
// Honest-oracle boundary: this module (and all of conformance/) must NOT import from `@/` (src/).

import type { OpenFgaJsonModel } from '@/ir/openfga-model.ts';

export type { OpenFgaJsonModel } from '@/ir/openfga-model.ts';

/** Tri-state result — widens OpenFGA's bool so "error vs false" (matrix §5) is expressible. */
export type TriState = 'true' | 'false' | 'error';

/** Common-core construct tags (matrix §2). v1 in-scope = C1–C8; C9–C11 are the second pass (§3.8). */
export type ConstructTag =
  | 'C1'
  | 'C2'
  | 'C3'
  | 'C4'
  | 'C5'
  | 'C6'
  | 'C7'
  | 'C8'
  | 'C9'
  | 'C10'
  | 'C11';

/** Why a case is fenced — runs against ≤1 engine, never cross-three (matrix §4 fenced, §5 excluded). */
export type FenceReason =
  | 'conditions'
  | 'consistency'
  | 'model-versioning'
  | 'list-users'
  | 'watch'
  | 'cycle'
  | 'max-depth'
  | 'wildcard-exclusion';

// --- Subjects -----------------------------------------------------------------------------------

/**
 * Subject as carried in the IR: a string. Three forms (docs/03 §3):
 *   "<type>:<id>"             direct
 *   "<type>:<id>#<relation>"  userset
 *   "<type>:*"                typed public wildcard
 * Structural parsing into {@link Subject} happens in src/tuple (Phase 3.1); the IR stays string-based
 * for YAML readability and OpenFGA-import parity.
 */
export type SubjectString = string;

/** Parsed, structured subject — the discriminated form produced by the tuple parser. */
export type Subject =
  | { readonly kind: 'direct'; readonly type: string; readonly id: string }
  | {
    readonly kind: 'userset';
    readonly type: string;
    readonly id: string;
    readonly relation: string;
  }
  | { readonly kind: 'wildcard'; readonly type: string };

// --- Model source -------------------------------------------------------------------------------

/**
 * The model in effect for a stage. `json` is canonical (what every driver receives). `dsl` is
 * authoring sugar, lowered to `json` at the test edge via @openfga/syntax-transformer BEFORE any
 * driver sees it — no driver ever receives DSL (docs/03 §2).
 */
export type ModelSource =
  | { readonly json: OpenFgaJsonModel }
  | { readonly dsl: string };

// --- Tuples -------------------------------------------------------------------------------------

/** A relationship tuple, split-field form (mirrors OpenFGA's `{ object, relation, user }`). */
export interface Tuple {
  readonly object: string;
  readonly relation: string;
  readonly user: SubjectString;
}

// --- Expand tree (canonical, order-independent at set nodes — docs/03 §5) -----------------------

// Mirrors OpenFGA's Expand UsersetTree: SHALLOW — a single level of `object#relation`. Computed
// usersets and TTUs are pointer LEAVES (not recursed), exactly as OpenFGA returns them (verified
// against the live server, 2026-06-04). `name` is dropped (query context is fixed). docs/03 §5.
export type ExpandTree =
  | { readonly kind: 'union'; readonly children: readonly ExpandTree[] }
  | { readonly kind: 'intersection'; readonly children: readonly ExpandTree[] }
  | { readonly kind: 'exclusion'; readonly base: ExpandTree; readonly subtract: ExpandTree }
  | { readonly kind: 'leaf-users'; readonly users: readonly SubjectString[] } // `this` — direct subjects
  | { readonly kind: 'leaf-computed'; readonly userset: string } // computed pointer, "object#relation"
  | { readonly kind: 'leaf-ttu'; readonly tupleset: string; readonly computed: string }; // C9+ pointer

// --- Assertions -------------------------------------------------------------------------------

export interface CheckAssertion {
  readonly tuple: {
    readonly object: string;
    readonly relation: string;
    readonly user: SubjectString;
  };
  readonly expectation: TriState;
}

export interface ListObjectsAssertion {
  readonly request: {
    readonly user: SubjectString;
    readonly type: string;
    readonly relation: string;
  };
  /** Sorted set of object ids; [] = empty; 'error' = errored. */
  readonly expectation: readonly string[] | 'error';
}

export interface ExpandAssertion {
  readonly request: { readonly object: string; readonly relation: string };
  readonly expectation: ExpandTree | 'error';
}

/** Accepted but fenced (list-users) in v1 — schema-valid, skipped by the runner (matrix §4). */
export interface ListUsersAssertion {
  readonly request: {
    readonly object: string;
    readonly relation: string;
    readonly filters: readonly string[];
  };
  readonly expectation: readonly SubjectString[] | 'error';
}

// --- Stage / case / suite ---------------------------------------------------------------------

export interface Stage {
  readonly model: ModelSource;
  /** Tuples WRITTEN at this stage (additive over prior stages). */
  readonly tuples: readonly Tuple[];
  readonly checkAssertions?: readonly CheckAssertion[];
  readonly expandAssertions?: readonly ExpandAssertion[];
  readonly listObjectsAssertions?: readonly ListObjectsAssertion[];
  readonly listUsersAssertions?: readonly ListUsersAssertion[];
}

export interface TestCase {
  readonly name: string;
  readonly scope?: readonly ConstructTag[];
  /** Present ⇒ fenced; runs against ≤1 engine, never cross-three. */
  readonly fenced?: FenceReason;
  readonly stages: readonly Stage[];
}

export interface TestSuite {
  readonly tests: readonly TestCase[];
}
