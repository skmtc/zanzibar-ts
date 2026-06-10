// @zanzibar-ts/testkit — four typed, function-style assertions over `node:assert/strict`.
// Plain calls (`assertEquals(actual, expected)`) rather than matcher chains; failures are ordinary
// `AssertionError`s, so any test runner reports them.
import { deepStrictEqual, fail, ok } from 'node:assert/strict';

/** Deep structural equality (`deepStrictEqual`), `actual` first. */
export function assertEquals<T>(actual: T, expected: T, msg?: string): void {
  deepStrictEqual(actual, expected, msg);
}

/** Truthiness assertion that NARROWS: after `assert(x !== undefined)`, `x` is typed non-undefined. */
export function assert(expr: unknown, msg?: string): asserts expr {
  ok(expr, msg);
}

type ErrorClass<E extends Error> = new (...args: never[]) => E;

/** Shared tail of assertThrows/assertRejects: class + message-substring checks on the caught value. */
function assertError<E extends Error>(
  caught: unknown,
  errorClass: ErrorClass<E> | undefined,
  msgIncludes: string | undefined,
  msg: string | undefined,
): unknown {
  if (errorClass === undefined) return caught;
  if (!(caught instanceof errorClass)) {
    fail(msg ?? `expected ${errorClass.name}, got ${String(caught)}`);
  }
  if (msgIncludes !== undefined && !caught.message.includes(msgIncludes)) {
    fail(
      msg ??
        `error message ${JSON.stringify(caught.message)} does not include ${JSON.stringify(msgIncludes)}`,
    );
  }
  return caught;
}

/** Asserts `fn` throws (optionally a specific class whose message includes `msgIncludes`) and
 * returns the thrown value. */
export function assertThrows(fn: () => unknown, msg?: string): unknown;
export function assertThrows<E extends Error>(
  fn: () => unknown,
  errorClass: ErrorClass<E>,
  msgIncludes?: string,
  msg?: string,
): E;
export function assertThrows<E extends Error>(
  fn: () => unknown,
  errorClassOrMsg?: ErrorClass<E> | string,
  msgIncludes?: string,
  msg?: string,
): unknown {
  let caught: unknown;
  let threw = false;
  try {
    fn();
  } catch (e) {
    caught = e;
    threw = true;
  }
  const message = typeof errorClassOrMsg === 'string' ? errorClassOrMsg : msg;
  if (!threw) fail(message ?? 'expected function to throw, but it did not');
  return assertError(
    caught,
    typeof errorClassOrMsg === 'function' ? errorClassOrMsg : undefined,
    msgIncludes,
    msg,
  );
}

/** Asserts the promise (or async fn) rejects (optionally with a specific class whose message
 * includes `msgIncludes`) and returns the rejection value. */
export function assertRejects(fn: () => Promise<unknown>, msg?: string): Promise<unknown>;
export function assertRejects<E extends Error>(
  fn: () => Promise<unknown>,
  errorClass: ErrorClass<E>,
  msgIncludes?: string,
  msg?: string,
): Promise<E>;
export async function assertRejects<E extends Error>(
  fn: () => Promise<unknown>,
  errorClassOrMsg?: ErrorClass<E> | string,
  msgIncludes?: string,
  msg?: string,
): Promise<unknown> {
  let caught: unknown;
  let rejected = false;
  try {
    await fn();
  } catch (e) {
    caught = e;
    rejected = true;
  }
  const message = typeof errorClassOrMsg === 'string' ? errorClassOrMsg : msg;
  if (!rejected) fail(message ?? 'expected promise to reject, but it did not');
  return assertError(
    caught,
    typeof errorClassOrMsg === 'function' ? errorClassOrMsg : undefined,
    msgIncludes,
    msg,
  );
}
