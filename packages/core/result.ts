// `Result<T, E>` — the value-not-exception channel used across `@zanzibar-ts/core` for outcomes that callers
// must handle (model validation, parsing, evaluation errors). Genuine programming/transport faults
// still throw; this type is for *expected* failure that is part of the contract (docs/07-engine-api).

/** The value-not-exception channel: an `ok` value of `T`, or an `error` of `E`. */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** Construct a successful {@link Result} carrying `value`. */
export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

/** Construct a failed {@link Result} carrying `error`. */
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
