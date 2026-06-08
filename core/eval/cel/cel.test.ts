// CEL evaluator unit + from-spec truth tables (§15.4, the triple-oracle's authorship-independent leg). The
// expected outcomes here are hand-derived from the CEL specification (not from any implementation) — the
// §9.19-style judge. The cel-js differential lives in `cel-differential.test.ts`; the live cel-go leg in 15.6.

import { assert, assertEquals } from '@std/assert';
import { evalCel, evalCondition, freeVariables, MAX_CEL_DEPTH, parseCel } from '@/eval/cel/cel.ts';
import type { CelValue } from '@/eval/cel/cel.ts';
import type { CelType } from '@/model/types.ts';

type Outcome =
  | { readonly kind: 'value'; readonly value: CelValue }
  | { readonly kind: 'eval-error'; readonly error: string }
  | {
    readonly kind: 'parse-error';
    readonly error: string;
    readonly errKind: 'syntax' | 'unsupported';
  };

function run(
  expr: string,
  ctx: Record<string, unknown> = {},
  types: Record<string, CelType> = {},
): Outcome {
  const parsed = parseCel(expr);
  if (!parsed.ok) {
    return { kind: 'parse-error', error: parsed.error.message, errKind: parsed.error.kind };
  }
  const r = evalCel(parsed.value, new Map(Object.entries(types)), new Map(Object.entries(ctx)));
  return r.ok ? { kind: 'value', value: r.value } : { kind: 'eval-error', error: r.error };
}

/** JSON with BigInt rendered as a decimal string (raw `JSON.stringify` throws on BigInt). */
function show(o: unknown): string {
  return JSON.stringify(o, (_, v) => typeof v === 'bigint' ? `${v}n` : v);
}

function expectInt(expr: string, expected: bigint): void {
  const o = run(expr);
  assert(o.kind === 'value', `${expr}: expected int value, got ${show(o)}`);
  assertEquals(o.value, { kind: 'int', value: expected }, expr);
}

function expectUint(expr: string, expected: bigint): void {
  const o = run(expr);
  assert(o.kind === 'value', `${expr}: expected uint value, got ${show(o)}`);
  assertEquals(o.value, { kind: 'uint', value: expected }, expr);
}

function expectDouble(expr: string, expected: number): void {
  const o = run(expr);
  assert(o.kind === 'value' && o.value.kind === 'double', `${expr}: expected double`);
  assert(
    o.value.value === expected || (Number.isNaN(o.value.value) && Number.isNaN(expected)),
    `${expr}: expected ${expected}, got ${o.value.value}`,
  );
}

function expectString(expr: string, expected: string): void {
  const o = run(expr);
  assert(o.kind === 'value', `${expr}: expected string value`);
  assertEquals(o.value, { kind: 'string', value: expected }, expr);
}

function expectBool(
  expr: string,
  expected: boolean,
  ctx: Record<string, unknown> = {},
  types: Record<string, CelType> = {},
): void {
  const o = run(expr, ctx, types);
  assert(o.kind === 'value', `${expr}: expected bool value, got ${show(o)}`);
  assertEquals(o.value, { kind: 'bool', value: expected }, expr);
}

function expectEvalError(
  expr: string,
  ctx: Record<string, unknown> = {},
  types: Record<string, CelType> = {},
): void {
  const o = run(expr, ctx, types);
  assert(o.kind === 'eval-error', `${expr}: expected eval error, got ${show(o)}`);
}

// --- literals ----------------------------------------------------------------------------------------

Deno.test('CEL literals: int / uint / double / bool / string / null', () => {
  expectInt('42', 42n);
  expectInt('0', 0n);
  expectUint('42u', 42n);
  expectUint('7U', 7n);
  expectDouble('1.5', 1.5);
  expectDouble('1e3', 1000);
  expectDouble('2.5e-1', 0.25);
  expectBool('true', true);
  expectBool('false', false);
  expectString('"hello"', 'hello');
  expectString("'world'", 'world');
  expectString('"a\\nb"', 'a\nb');
  expectString('"\\u0041"', 'A');
  const nullOut = run('null');
  assert(nullOut.kind === 'value' && nullOut.value.kind === 'null');
});

// --- arithmetic (same-type only; int64/uint64 bounded) -----------------------------------------------

Deno.test('CEL arithmetic: int', () => {
  expectInt('1 + 2', 3n);
  expectInt('10 - 3', 7n);
  expectInt('4 * 5', 20n);
  expectInt('7 / 2', 3n); // truncates toward zero
  expectInt('-7 / 2', -3n);
  expectInt('7 % 3', 1n);
  expectInt('-7 % 3', -1n); // sign follows the dividend (C / cel-go semantics)
  expectInt('7 % -3', 1n);
  expectInt('-5', -5n);
  expectInt('- -5', 5n);
  expectInt('2 + 3 * 4', 14n); // precedence
  expectInt('(2 + 3) * 4', 20n);
});

Deno.test('CEL arithmetic: int64 bounds and division-by-zero are errors (fail-closed)', () => {
  expectInt('9223372036854775807', 9223372036854775807n); // INT64_MAX literal
  expectInt('-9223372036854775808', -9223372036854775808n); // INT64_MIN via unary-minus fold
  expectEvalError('9223372036854775807 + 1'); // int64 overflow
  expectEvalError('9223372036854775808'); // bare literal past INT64_MAX
  expectEvalError('-9223372036854775808 / -1'); // INT64_MIN / -1 overflows
  expectEvalError('1 / 0');
  expectEvalError('1 % 0');
});

Deno.test('CEL arithmetic: uint and double', () => {
  expectUint('3u + 4u', 7n);
  expectUint('10u / 3u', 3n);
  expectEvalError('2u - 3u'); // uint underflow
  expectEvalError('1u / 0u');
  expectDouble('1.5 + 2.0', 3.5);
  expectDouble('7.0 / 2.0', 3.5);
  expectDouble('1.0 / 0.0', Infinity); // IEEE — NOT an error
  expectDouble('-1.0 / 0.0', -Infinity);
  expectDouble('0.0 / 0.0', NaN);
});

Deno.test('CEL arithmetic: mixed numeric types are "no such overload" (fail-closed)', () => {
  expectEvalError('1 + 2.0');
  expectEvalError('1 * 2u');
  expectEvalError('1.0 % 2.0'); // no double modulus
  expectEvalError('-(1u)'); // no unary minus on uint
});

Deno.test('CEL string concatenation', () => {
  expectString('"a" + "b" + "c"', 'abc');
  expectEvalError('"a" - "b"');
  expectEvalError('"a" + 1');
});

// --- comparison --------------------------------------------------------------------------------------

Deno.test('CEL ordering: same-type and cross-type numeric', () => {
  expectBool('1 < 2', true);
  expectBool('2 <= 2', true);
  expectBool('3 > 2', true);
  expectBool('2 >= 3', false);
  expectBool('1 < 2.0', true); // cross-type numeric ordering allowed
  expectBool('2.5 > 2', true);
  expectBool('"a" < "b"', true);
  expectBool('"b" < "a"', false);
  expectEvalError('true < false'); // no bool ordering
  expectEvalError('"a" < 1'); // string vs int
  expectEvalError('1 < 2 < 3'); // chained → (bool) < int
});

Deno.test('CEL equality requires the same type (cross-type → error, fail-closed)', () => {
  expectBool('1 == 1', true);
  expectBool('1 != 2', true);
  expectBool('"a" == "a"', true);
  expectBool('true == true', true);
  expectBool('false != true', true);
  expectBool('1.5 == 1.5', true);
  expectBool('null == null', true);
  expectBool('null != null', false);
  expectEvalError('1 == 1u'); // cross-type
  expectEvalError('1 == 1.0');
  expectEvalError('1 == "a"');
  expectEvalError('1 == null');
});

// --- logic (short-circuit / error absorption) --------------------------------------------------------

Deno.test('CEL logic: && / || / ! with cel-go error absorption', () => {
  expectBool('true && true', true);
  expectBool('true && false', false);
  expectBool('false || true', true);
  expectBool('false || false', false);
  expectBool('!true', false);
  expectBool('!(1 < 2)', false);
  // absorption: a `false` on either side of `&&` wins even if the other side errors (missing param).
  expectBool('false && x', false, {}, { x: 'bool' });
  expectBool('x && false', false, {}, { x: 'bool' });
  expectBool('true || x', true, {}, { x: 'bool' });
  expectBool('x || true', true, {}, { x: 'bool' });
  // no absorbing value present → the error propagates.
  expectEvalError('x && true', {}, { x: 'bool' });
  expectEvalError('x || false', {}, { x: 'bool' });
  expectEvalError('!1'); // non-bool
});

Deno.test('CEL ternary', () => {
  expectInt('true ? 1 : 2', 1n);
  expectInt('false ? 1 : 2', 2n);
  expectString('1 < 2 ? "lo" : "hi"', 'lo');
  expectEvalError('1 ? 2 : 3'); // non-bool condition
});

Deno.test('CEL ternary does not evaluate the untaken branch', () => {
  const o = run('true ? 1 : x', {}, { x: 'int' });
  assert(o.kind === 'value' && o.value.kind === 'int' && o.value.value === 1n);
});

// --- timestamp / duration ----------------------------------------------------------------------------

Deno.test('CEL timestamp / duration constructors, comparison, arithmetic', () => {
  expectBool('timestamp("2020-01-01T00:00:00Z") < timestamp("2021-01-01T00:00:00Z")', true);
  expectBool('duration("60s") == duration("1m")', true);
  expectBool('duration("1h") > duration("59m")', true);
  expectBool(
    'timestamp("2020-01-01T00:00:00Z") + duration("60s") == timestamp("2020-01-01T00:01:00Z")',
    true,
  );
  expectBool(
    'timestamp("2020-01-01T00:01:00Z") - timestamp("2020-01-01T00:00:00Z") == duration("60s")',
    true,
  );
  expectEvalError('timestamp("nope")');
  expectEvalError('duration("60")'); // bare number, no unit
  expectEvalError('timestamp("2020-01-01T00:00:00Z") < duration("60s")'); // no overload
});

// --- parameters / context --------------------------------------------------------------------------

Deno.test('CEL parameters: coercion, missing-param is an ERROR (not deny)', () => {
  expectBool('x < 100', true, { x: 10 }, { x: 'int' });
  expectBool('x < 100', false, { x: 101 }, { x: 'int' });
  expectEvalError('x < 100', {}, { x: 'int' }); // missing param → error (OpenFGA code 2000)
  expectBool('p < 1.5', true, { p: 1.0 }, { p: 'double' });
  expectBool('s == "ok"', true, { s: 'ok' }, { s: 'string' });
  expectBool('b', true, { b: true }, { b: 'bool' });
  expectBool('ts < timestamp("2030-01-01T00:00:00Z")', true, {
    ts: '2020-01-01T00:00:00Z',
  }, { ts: 'timestamp' });
  // a string param where an int is declared → coercion error.
  expectEvalError('x < 100', { x: 'not-an-int' }, { x: 'int' });
  // an integer param accepted from a decimal string.
  expectBool('x == 42', true, { x: '42' }, { x: 'int' });
});

Deno.test('evalCondition coerces to bool; a non-bool result is an error', () => {
  const parsed = parseCel('1 + 1');
  assert(parsed.ok);
  const r = evalCondition(parsed.value, new Map(), new Map());
  assert(!r.ok); // int, not bool
  const parsedBool = parseCel('1 < 2');
  assert(parsedBool.ok);
  const rb = evalCondition(parsedBool.value, new Map(), new Map());
  assert(rb.ok && rb.value === true);
});

// --- free variables (build-time validation aid) -----------------------------------------------------

Deno.test('freeVariables collects identifiers, not keywords / call targets', () => {
  const parsed = parseCel(
    'x < 100 && y == "a" || b ? timestamp("2020-01-01T00:00:00Z") < t : false',
  );
  assert(parsed.ok);
  assertEquals([...freeVariables(parsed.value)].sort(), ['b', 't', 'x', 'y']);
});

// --- parse-time fencing (out-of-subset → unsupported; malformed → syntax) ----------------------------

Deno.test('CEL parser fences out-of-subset constructs as `unsupported`', () => {
  const fenced = [
    '"abc".startsWith("a")', // member function
    'x.y', // member access
    'a[0]', // indexing
    '[1, 2, 3]', // list literal
    '{1: 2}', // map literal
    '1 in [1, 2]', // `in`
    'size("abc")', // unknown function
    'has(x)', // unknown function
  ];
  for (const expr of fenced) {
    const o = run(expr);
    assert(
      o.kind === 'parse-error' && o.errKind === 'unsupported',
      `${expr}: expected unsupported`,
    );
  }
});

Deno.test('CEL parser reports malformed input as `syntax`', () => {
  const malformed = ['1 +', '(1 + 2', '1 2', '* 3', '"unterminated', '1 = 2', '@'];
  for (const expr of malformed) {
    const o = run(expr);
    assert(o.kind === 'parse-error' && o.errKind === 'syntax', `${expr}: expected syntax error`);
  }
});

// --- bounds (DoS posture) ----------------------------------------------------------------------------

Deno.test('CEL parser is depth-bounded (nested parens and flat chains both rejected)', () => {
  const nested = `${'('.repeat(MAX_CEL_DEPTH + 50)}1${')'.repeat(MAX_CEL_DEPTH + 50)}`;
  assert(!parseCel(nested).ok);
  const flatChain = Array.from({ length: MAX_CEL_DEPTH + 50 }, () => '1').join(' + ');
  const o = parseCel(flatChain);
  assert(!o.ok && o.error.kind === 'syntax');
  // a modest expression is fine.
  assert(parseCel('1 + 2 + 3 + 4 + 5').ok);
});

Deno.test('CEL never throws for an evaluation outcome (errors are values)', () => {
  for (const expr of ['1/0', 'x', '1 + 2.0', 'true && x', '9223372036854775807 + 1']) {
    const parsed = parseCel(expr);
    if (!parsed.ok) continue;
    const r = evalCel(parsed.value, new Map(), new Map()); // no throw, even with unbound `x`
    assert(typeof r.ok === 'boolean');
  }
});
