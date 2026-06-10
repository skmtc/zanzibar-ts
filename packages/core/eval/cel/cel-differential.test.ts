// CEL differential: `ours == cel-js` (§15.4, the triple-oracle's in-process independent-impl leg).
// `@marcbachmann/cel-js` is an independently-written CEL implementation. It is a DEV/TEST-ONLY import —
// NEVER imported by engine code or the shipped bundle (it is ~149KB; the boundary/no-eval rules + the
// ~20KB bundle budget guard against it leaking in). A generated `(expression, context)` fuzz asserts the
// two agree every commit, giving conditioned evaluation an offline differential the fenced reference can't.
//
// Fairness: cel-js infers a value's CEL type from its JS runtime type, while ours uses the model's DECLARED
// parameter type. We bridge by passing the SAME context object to both with JS types that map 1:1 — `bigint`
// for an `int` param (cel-js reads it as int, ours coerces bigint→int), `number` for `double`, etc.
//
// Known ours≠cel-js divergences, EXCLUDED here (ours matches cel-go, the canonical engine; cel-js is the
// outlier) — confirmed live against cel-go in 15.6: (a) bool ordering `true < false` (cel-go/ours error,
// cel-js returns a bool); (b) cross-type numeric equality `1 == 1.0` (cel-go is true, cel-js/ours error —
// here ours and cel-js agree by both erroring, the fail-closed direction).

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import { evaluate } from '@marcbachmann/cel-js';
import { match } from 'ts-pattern';
import { evalCel, parseCel } from '#eval/cel/cel.ts';
import type { CelValue } from '#eval/cel/cel.ts';
import type { CelType } from '#model/types.ts';

// Fixed parameter universe for the fuzzer: int x,y · double p,q · bool b,c · string s,t.
const PARAM_TYPES: ReadonlyMap<string, CelType> = new Map([
  ['x', 'int'],
  ['y', 'int'],
  ['p', 'double'],
  ['q', 'double'],
  ['b', 'bool'],
  ['c', 'bool'],
  ['s', 'string'],
  ['t', 'string'],
]);

type Context = Record<string, unknown>;

/** A canonical outcome string for either engine, so agreement is a string compare. NaN/±Inf and BigInt are
 * normalized; an error (eval error in ours, a thrown exception in cel-js) collapses to `ERROR`. */
function normalizeOurs(v: CelValue): string {
  return match(v)
    .with({ kind: 'int' }, (x) => `int:${x.value}`)
    .with({ kind: 'uint' }, (x) => `uint:${x.value}`)
    .with({ kind: 'double' }, (x) => `double:${canonNumber(x.value)}`)
    .with({ kind: 'bool' }, (x) => `bool:${x.value}`)
    .with({ kind: 'string' }, (x) => `string:${x.value}`)
    .with({ kind: 'null' }, () => 'null')
    .with({ kind: 'timestamp' }, (x) => `ts:${x.ms}`)
    .with({ kind: 'duration' }, (x) => `dur:${x.ms}`)
    .exhaustive();
}

function normalizeCelJs(v: unknown): string {
  if (typeof v === 'bigint') return `int:${v}`;
  if (typeof v === 'number') return `double:${canonNumber(v)}`;
  if (typeof v === 'boolean') return `bool:${v}`;
  if (typeof v === 'string') return `string:${v}`;
  if (v === null) return 'null';
  if (v instanceof Date) return `ts:${v.getTime()}`;
  if (typeof v === 'object' && v?.constructor?.name === 'UnsignedInt') {
    return `uint:${BigInt(String(v))}`;
  }
  return `other:${String(v)}`;
}

function canonNumber(n: number): string {
  if (Number.isNaN(n)) return 'NaN';
  return `${n}`; // toString collapses -0→"0"; ±Infinity render distinctly
}

function oursOutcome(expr: string, ctx: Context): string | 'PARSE_FAIL' {
  const parsed = parseCel(expr);
  if (!parsed.ok) return 'PARSE_FAIL'; // a generation artifact (e.g. depth bound) — not an eval-semantics case
  const r = evalCel(parsed.value, PARAM_TYPES, new Map(Object.entries(ctx)));
  return r.ok ? normalizeOurs(r.value) : 'ERROR';
}

function celjsOutcome(expr: string, ctx: Context): string {
  try {
    return normalizeCelJs(evaluate(expr, ctx));
  } catch {
    return 'ERROR';
  }
}

// --- curated cases (breadth, including the error-producing corners) ----------------------------------

test('CEL differential: curated cases agree ours == cel-js', () => {
  const cases: ReadonlyArray<readonly [string, Context]> = [
    // arithmetic
    ['1 + 2', {}],
    ['10 - 3 * 2', {}],
    ['7 / 2', {}],
    ['-7 / 2', {}],
    ['7 % 3', {}],
    ['-7 % 3', {}],
    ['3u + 4u', {}],
    ['10u / 3u', {}],
    ['1.5 * 2.0', {}],
    ['7.0 / 2.0', {}],
    ['1.0 / 0.0', {}], // ±Inf, both
    ['0.0 / 0.0', {}], // NaN, both
    // overflow / div-zero (both ERROR)
    ['9223372036854775807 + 1', {}],
    ['1 / 0', {}],
    ['1 % 0', {}],
    ['2u - 3u', {}],
    // mixed-type / cross-type (both ERROR, fail-closed)
    ['1 + 2.0', {}],
    ['1 == 1u', {}],
    ['1 == 1.0', {}],
    ['1 == null', {}],
    ['-(1u)', {}],
    // ordering
    ['1 < 2', {}],
    ['1 < 2.0', {}],
    ['2.5 >= 2', {}],
    ['"abc" < "abd"', {}],
    // equality
    ['1 == 1', {}],
    ['"x" != "y"', {}],
    ['true == false', {}],
    ['null == null', {}],
    // logic + absorption
    ['true && false', {}],
    ['false || true', {}],
    ['!(1 < 2)', {}],
    ['(1 / 0 == 0) && false', {}], // left errors, right false → absorbed to false
    ['true || (1 / 0 == 0)', {}],
    // ternary
    ['1 < 2 ? 10 : 20', {}],
    ['false ? 1 : 2', {}],
    // string
    ['"a" + "b" + "c"', {}],
    // timestamp / duration (→ bool)
    ['timestamp("2020-01-01T00:00:00Z") < timestamp("2021-01-01T00:00:00Z")', {}],
    ['duration("60s") == duration("1m")', {}],
    ['duration("1h30m") > duration("89m")', {}],
    ['timestamp("2020-01-01T00:00:00Z") + duration("1h") == timestamp("2020-01-01T01:00:00Z")', {}],
    // params (bigint → int for both engines)
    ['x < 100', { x: 10n }],
    ['x < 100', { x: 101n }],
    ['x / 3', { x: 10n }],
    ['x + y', { x: 2n, y: 3n }],
    ['p < q', { p: 1.5, q: 2.5 }],
    ['s + "!"', { s: 'hi' }],
    ['b && c', { b: true, c: false }],
  ];
  for (const [expr, ctx] of cases) {
    const ours = oursOutcome(expr, ctx);
    const celjs = celjsOutcome(expr, ctx);
    assert(
      ours === celjs,
      `divergence on "${expr}" ${JSON.stringify(
        ctx,
        bigintReplacer,
      )}: ours=${ours} cel-js=${celjs}`,
    );
  }
});

function bigintReplacer(_: string, v: unknown): unknown {
  return typeof v === 'bigint' ? `${v}n` : v;
}

// --- generated fuzz: random boolean condition expressions over typed params --------------------------

const { boolExpr } = fc.letrec((tie) => ({
  intExpr: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.constantFrom('x', 'y'),
    fc.bigInt({ min: -50n, max: 50n }).map((n) => `${n}`),
    fc
      .tuple(tie('intExpr'), fc.constantFrom('+', '-', '*'), tie('intExpr'))
      .map(([a, o, b]) => `(${a} ${o} ${b})`),
  ),
  doubleExpr: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.constantFrom('p', 'q'),
    fc.double({ min: -50, max: 50, noNaN: true, noDefaultInfinity: true }).map(fmtDouble),
    fc
      .tuple(tie('doubleExpr'), fc.constantFrom('+', '-', '*', '/'), tie('doubleExpr'))
      .map(([a, o, b]) => `(${a} ${o} ${b})`),
  ),
  stringExpr: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.constantFrom('s', 't'),
    fc.constantFrom('"a"', '"b"', '"ab"', '""'),
    fc.tuple(tie('stringExpr'), tie('stringExpr')).map(([a, b]) => `(${a} + ${b})`),
  ),
  boolExpr: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.constantFrom('b', 'c', 'true', 'false'),
    fc
      .tuple(tie('intExpr'), fc.constantFrom('<', '<=', '>', '>=', '==', '!='), tie('intExpr'))
      .map(([a, o, b]) => `(${a} ${o} ${b})`),
    fc
      .tuple(
        tie('doubleExpr'),
        fc.constantFrom('<', '<=', '>', '>=', '==', '!='),
        tie('doubleExpr'),
      )
      .map(([a, o, b]) => `(${a} ${o} ${b})`),
    // cross-type numeric ORDERING only (cross-type equality is a noted divergence — excluded)
    fc
      .tuple(tie('intExpr'), fc.constantFrom('<', '<=', '>', '>='), tie('doubleExpr'))
      .map(([a, o, b]) => `(${a} ${o} ${b})`),
    fc
      .tuple(
        tie('stringExpr'),
        fc.constantFrom('<', '<=', '>', '>=', '==', '!='),
        tie('stringExpr'),
      )
      .map(([a, o, b]) => `(${a} ${o} ${b})`),
    fc
      .tuple(tie('boolExpr'), fc.constantFrom('&&', '||'), tie('boolExpr'))
      .map(([a, o, b]) => `(${a} ${o} ${b})`),
    tie('boolExpr').map((e) => `!(${e})`),
    fc
      .tuple(tie('boolExpr'), tie('boolExpr'), tie('boolExpr'))
      .map(([cnd, a, b]) => `(${cnd} ? ${a} : ${b})`),
  ),
})) as { boolExpr: fc.Arbitrary<string> };

/** A double literal that always lexes as a double (an integer-valued sample needs an explicit `.0`). */
function fmtDouble(n: number): string {
  return Number.isInteger(n) ? `${n}.0` : `${n}`;
}

const arbContext = fc.record({
  x: fc.bigInt({ min: -1000n, max: 1000n }),
  y: fc.bigInt({ min: -1000n, max: 1000n }),
  p: fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
  q: fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
  b: fc.boolean(),
  c: fc.boolean(),
  s: fc.constantFrom('a', 'b', 'ab', '', 'z'),
  t: fc.constantFrom('a', 'b', 'ab', '', 'z'),
});

test('CEL differential: ours == cel-js over generated boolean expressions (2000 runs)', () => {
  fc.assert(
    fc.property(boolExpr, arbContext, (expr, ctx) => {
      const ours = oursOutcome(expr, ctx);
      if (ours === 'PARSE_FAIL') return true; // depth-bound artifact; parse bounds are tested separately
      const celjs = celjsOutcome(expr, ctx);
      return ours === celjs;
    }),
    { numRuns: 2000 },
  );
});
