// CEL runtime values (§15.4) — the typed result of evaluating an in-scope CEL expression. The subset is
// scalars only (docs/13): int·uint·double·bool·string·null + timestamp·duration. Out-of-scope CEL types
// (bytes·ipaddress·list·map) never reach here — they are rejected at `buildModel` (fail-closed).
//
// Numeric representation matches cel-go (the canonical oracle) to avoid cross-impl divergence:
//   • int  → bigint bounded to int64  [-2^63, 2^63-1]
//   • uint → bigint bounded to uint64 [0, 2^64-1]
//   • double → JS number (IEEE-754 float64)
//   • timestamp / duration → epoch-milliseconds / milliseconds as numbers (ms resolution; sub-ms
//     nanosecond precision is a documented subset limitation — the offline oracle cel-js is also ms).

import { match } from 'ts-pattern';
import { err, ok, type Result } from '@/result.ts';
import type { CelType } from '@/model/types.ts';

/** Lower bound of the CEL `int` (int64) range. */
export const INT64_MIN = -(2n ** 63n);
/** Upper bound of the CEL `int` (int64) range. */
export const INT64_MAX = 2n ** 63n - 1n;
/** Upper bound of the CEL `uint` (uint64) range. */
export const UINT64_MAX = 2n ** 64n - 1n;

/** A CEL runtime value — the typed result of evaluating an in-scope CEL expression (scalars only). */
export type CelValue =
  | { readonly kind: 'int'; readonly value: bigint }
  | { readonly kind: 'uint'; readonly value: bigint }
  | { readonly kind: 'double'; readonly value: number }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'null' }
  | { readonly kind: 'timestamp'; readonly ms: number }
  | { readonly kind: 'duration'; readonly ms: number };

// Constructors.
/** Construct a CEL `bool` value. */
export const celBool = (value: boolean): CelValue => ({ kind: 'bool', value });
/** Construct a CEL `double` value. */
export const celDouble = (value: number): CelValue => ({ kind: 'double', value });
/** Construct a CEL `string` value. */
export const celString = (value: string): CelValue => ({ kind: 'string', value });
/** The CEL `null` value. */
export const celNull: CelValue = { kind: 'null' };
/** Construct a CEL `timestamp` value from epoch-milliseconds. */
export const celTimestamp = (ms: number): CelValue => ({ kind: 'timestamp', ms });
/** Construct a CEL `duration` value from milliseconds. */
export const celDuration = (ms: number): CelValue => ({ kind: 'duration', ms });

/** int64-bounded int constructor: overflow is an error VALUE (never a wrong result), matching cel-go. */
export function celInt(value: bigint): Result<CelValue, string> {
  if (value < INT64_MIN || value > INT64_MAX) return err(`integer overflow: ${value}`);
  return ok({ kind: 'int', value });
}

/** uint64-bounded uint constructor: under/overflow is an error VALUE, matching cel-go. */
export function celUint(value: bigint): Result<CelValue, string> {
  if (value < 0n || value > UINT64_MAX) return err(`unsigned integer overflow: ${value}`);
  return ok({ kind: 'uint', value });
}

/** A human-readable CEL type name for "no such overload" diagnostics. */
export function typeName(v: CelValue): string {
  return v.kind;
}

/** RFC 3339 timestamp (the only format cel-go's `timestamp()` accepts). Strict regex BEFORE `Date.parse`,
 * so sloppy formats (`Date`'s leniency) are rejected — fail-closed. */
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** Parse an RFC 3339 string into a CEL `timestamp`; a non-conforming string is an error value. */
export function parseTimestamp(s: string): Result<CelValue, string> {
  if (!RFC3339.test(s)) {
    return err(`timestamp() requires an RFC 3339 string, got "${s}"`);
  }
  const ms = new Date(s).getTime();
  if (Number.isNaN(ms)) return err(`timestamp() could not parse "${s}"`);
  return ok(celTimestamp(ms));
}

// Go-style duration: a sequence of `<number><unit>` segments (e.g. `1h30m`, `1.5s`, `100ms`), optionally
// signed. Bare numbers are rejected (cel-go/cel-js both require a unit). Units → milliseconds.
const DURATION_UNIT_MS: ReadonlyMap<string, number> = new Map([
  ['ns', 1e-6],
  ['us', 1e-3],
  ['µs', 1e-3],
  ['ms', 1],
  ['s', 1000],
  ['m', 60_000],
  ['h', 3_600_000],
]);
const DURATION_SEGMENT = /(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/g;
const DURATION_FULL = /^-?(?:\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h))+$/;

/** Parse a Go-style duration (e.g. `1h30m`, `100ms`) into a CEL `duration`; bad input is an error value. */
export function parseDuration(s: string): Result<CelValue, string> {
  if (!DURATION_FULL.test(s)) return err(`duration() could not parse "${s}"`);
  const negative = s.startsWith('-');
  const body = negative ? s.slice(1) : s;
  let ms = 0;
  for (const match of body.matchAll(DURATION_SEGMENT)) {
    const magnitude = Number(match[1]);
    const unitMs = DURATION_UNIT_MS.get(match[2]);
    if (unitMs === undefined) return err(`duration() unknown unit in "${s}"`);
    ms += magnitude * unitMs;
  }
  return ok(celDuration(negative ? -ms : ms));
}

/** Coerce a raw request-context value (JSON-shaped `unknown`) into a {@link CelValue} of the parameter's
 * declared {@link CelType}. A type mismatch is an error VALUE (→ `condition_error` at the engine), never a
 * throw and never a silent wrong type. Lookups are explicit (no prototype walking — risk posture, docs/13). */
export function coerceContextValue(
  name: string,
  raw: unknown,
  type: CelType,
): Result<CelValue, string> {
  return match(type)
    .with('int', () => coerceIntLike(name, raw, 'int'))
    .with('uint', () => coerceIntLike(name, raw, 'uint'))
    .with('double', () => coerceDouble(name, raw))
    .with(
      'bool',
      () =>
        typeof raw === 'boolean'
          ? ok(celBool(raw))
          : err(`parameter "${name}" expected bool, got ${jsType(raw)}`),
    )
    .with(
      'string',
      () =>
        typeof raw === 'string'
          ? ok(celString(raw))
          : err(`parameter "${name}" expected string, got ${jsType(raw)}`),
    )
    .with(
      'timestamp',
      () =>
        typeof raw === 'string'
          ? parseTimestamp(raw)
          : err(`parameter "${name}" expected an RFC 3339 timestamp string, got ${jsType(raw)}`),
    )
    .with(
      'duration',
      () =>
        typeof raw === 'string'
          ? parseDuration(raw)
          : err(`parameter "${name}" expected a duration string, got ${jsType(raw)}`),
    )
    .exhaustive();
}

function coerceIntLike(
  name: string,
  raw: unknown,
  kind: 'int' | 'uint',
): Result<CelValue, string> {
  const asBig = toBigInt(raw);
  if (asBig === undefined) {
    return err(`parameter "${name}" expected ${kind}, got ${jsType(raw)}`);
  }
  return kind === 'int' ? celInt(asBig) : celUint(asBig);
}

/** A JSON value → bigint when it is an integer (number/bigint/decimal string); `undefined` otherwise. */
function toBigInt(raw: unknown): bigint | undefined {
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number') return Number.isInteger(raw) ? BigInt(raw) : undefined;
  if (typeof raw === 'string' && /^-?\d+$/.test(raw)) return BigInt(raw);
  return undefined;
}

function coerceDouble(name: string, raw: unknown): Result<CelValue, string> {
  if (typeof raw === 'number') return ok(celDouble(raw));
  if (typeof raw === 'bigint') return ok(celDouble(Number(raw)));
  if (typeof raw === 'string' && raw.trim() !== '' && !Number.isNaN(Number(raw))) {
    return ok(celDouble(Number(raw)));
  }
  return err(`parameter "${name}" expected double, got ${jsType(raw)}`);
}

function jsType(raw: unknown): string {
  return raw === null ? 'null' : typeof raw;
}
