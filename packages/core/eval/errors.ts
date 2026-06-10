// Evaluation error — thrown deep in resolution and caught at the engine/driver boundary into a
// `Result`/`Decision` (the recursive resolvers stay clean, returning plain values). Mirrors the
// reference oracle's `ReferenceEvalError` shape independently. `category` maps to the tri-state
// `error` (docs/05 §6); the message is diagnostic.

import type { ErrorCategory } from '@zanzibar-ts/model/errors';

export class EvalError extends Error {
  readonly category: ErrorCategory;
  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.name = 'EvalError';
    this.category = category;
  }
}
