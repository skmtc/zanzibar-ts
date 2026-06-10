// The authorization-model storage contract (CHECKLIST §12, docs/10-model-storage). A NEW persistence concern
// alongside the tuple store: a deployable service stores models per logical store, VERSIONED — each `put` is a
// new immutable version (OpenFGA's `authorization_model_id`), and a read either takes the latest or pins one.
// Async by design (the same reason `TupleStore` is) so the in-memory impl and a D1 impl share one interface.
// The store persists; it does NOT validate semantics — `buildModel` remains the semantic gate.

import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';

/** A stored model paired with its version id. */
export interface StoredModel {
  /** The version id assigned at `put` time. */
  readonly id: string;
  /** The stored model at that version. */
  readonly model: OpenFgaJsonModel;
}

/** The async, versioned authorization-model storage contract (§12); persists but does not validate. */
export interface ModelStore {
  /** Store a NEW immutable version (even of an identical model); returns its version id. */
  put(model: OpenFgaJsonModel): Promise<string>;

  /** The model at `id`, or `undefined` if no such version. */
  get(id: string): Promise<OpenFgaJsonModel | undefined>;

  /** The newest stored version, or `undefined` if none has been stored. */
  latest(): Promise<StoredModel | undefined>;

  /** All version ids, NEWEST FIRST. */
  list(): Promise<readonly string[]>;

  /** Drop all stored versions. */
  reset(): Promise<void>;
}

/** Format a monotonic sequence number as a zero-padded version id so lexicographic order == creation order.
 * 12 digits comfortably exceeds any realistic version count; shared by the in-memory and D1 stores. */
export function formatModelId(seq: number): string {
  return String(seq).padStart(12, '0');
}
