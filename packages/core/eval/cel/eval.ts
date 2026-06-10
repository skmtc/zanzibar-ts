// CEL tree-walking evaluator (§15.4) — a parsed {@link CelAst} + parameter types + a request context →
// `Result<CelValue, string>`. It NEVER throws for an evaluation outcome: a missing/invalid parameter, a
// type mismatch ("no such overload"), integer overflow, or division by zero are all error VALUES (mapped to
// the `condition_error` category at the engine). The only code that runs is this walker — no JS `eval`.
//
// Semantics match cel-go (the canonical oracle) and are pinned offline against cel-js (the in-process
// dev-oracle, §15.4). Notable subset rules, all FAIL-CLOSED (an out-of-overload case errors, never grants):
//   • arithmetic requires matching numeric types (`int+double` is "no such overload", as in cel-go);
//   • ordering (`< <= > >=`) allows cross-type numerics (exact for int/uint via bigint; via float64 when a
//     double is involved — a documented ms/precision limit for huge magnitudes), same-type otherwise;
//   • equality (`== !=`) requires the SAME type (cross-type → error — matches cel-js; cel-go is laxer here,
//     a noted divergence resolved live in 15.6; erroring is the safe direction for a grant decision);
//   • `&&`/`||` are commutative with error-absorption (`false && <error>` → false), as in cel-go;
//   • int/uint arithmetic is int64/uint64-bounded (overflow → error); double division by zero is IEEE
//     (±Inf/NaN, no error); int/uint division/modulus by zero is an error.

import { match, P } from 'ts-pattern';
import { err, ok, type Result } from '#result.ts';
import type { CelType } from '#model/types.ts';
import type { CelAst, CelBinaryOp } from '#eval/cel/ast.ts';
import {
  celBool,
  celDouble,
  celDuration,
  celInt,
  celString,
  celTimestamp,
  celUint,
  type CelValue,
  coerceContextValue,
  parseDuration,
  parseTimestamp,
  typeName,
} from '#eval/cel/value.ts';

/** A request context: parameter name → raw JSON value. An explicit map (no prototype walking — docs/13). */
export type CelContext = ReadonlyMap<string, unknown>;

type OrderOp = '<' | '<=' | '>' | '>=';

/** Evaluate a parsed expression to a {@link CelValue}, or an error message (→ `condition_error`). */
export function evalCel(
  ast: CelAst,
  paramTypes: ReadonlyMap<string, CelType>,
  context: CelContext,
): Result<CelValue, string> {
  return match(ast)
    .with({ kind: 'lit' }, (a) => evalLiteral(a.value))
    .with({ kind: 'ident' }, (a) => lookup(a.name, paramTypes, context))
    .with({ kind: 'unary' }, (a) => {
      const operand = evalCel(a.operand, paramTypes, context);
      if (!operand.ok) return operand;
      return applyUnary(a.op, operand.value);
    })
    .with({ kind: 'ternary' }, (a) => {
      const cond = evalCel(a.cond, paramTypes, context);
      if (!cond.ok) return cond;
      if (cond.value.kind !== 'bool') {
        return err(`ternary condition must be bool, got ${typeName(cond.value)}`);
      }
      return evalCel(cond.value.value ? a.then : a.otherwise, paramTypes, context);
    })
    .with({ kind: 'binary' }, (a) => {
      if (a.op === '&&' || a.op === '||') {
        return evalLogical(
          a.op,
          evalCel(a.left, paramTypes, context),
          evalCel(a.right, paramTypes, context),
        );
      }
      const left = evalCel(a.left, paramTypes, context);
      if (!left.ok) return left;
      const right = evalCel(a.right, paramTypes, context);
      if (!right.ok) return right;
      return applyBinary(a.op, left.value, right.value);
    })
    .with({ kind: 'call' }, (a) => {
      const arg = evalCel(a.arg, paramTypes, context);
      if (!arg.ok) return arg;
      if (arg.value.kind !== 'string') {
        return err(`${a.callee}() requires a string argument, got ${typeName(arg.value)}`);
      }
      return a.callee === 'timestamp'
        ? parseTimestamp(arg.value.value)
        : parseDuration(arg.value.value);
    })
    .exhaustive();
}

/** Evaluate a parsed expression as a boolean CONDITION (the engine's use): a non-bool result is an error. */
export function evalCondition(
  ast: CelAst,
  paramTypes: ReadonlyMap<string, CelType>,
  context: CelContext,
): Result<boolean, string> {
  const result = evalCel(ast, paramTypes, context);
  if (!result.ok) return result;
  if (result.value.kind !== 'bool') {
    return err(`condition did not evaluate to a boolean (got ${typeName(result.value)})`);
  }
  return ok(result.value.value);
}

/** The parameter names referenced by an expression (for build-time "free vars ⊆ declared params"). */
export function freeVariables(ast: CelAst): ReadonlySet<string> {
  const out = new Set<string>();
  collectVars(ast, out);
  return out;
}

function collectVars(ast: CelAst, out: Set<string>): void {
  match(ast)
    .with({ kind: 'ident' }, (a) => out.add(a.name))
    .with({ kind: 'lit' }, () => undefined)
    .with({ kind: 'unary' }, (a) => collectVars(a.operand, out))
    .with({ kind: 'binary' }, (a) => {
      collectVars(a.left, out);
      collectVars(a.right, out);
    })
    .with({ kind: 'ternary' }, (a) => {
      collectVars(a.cond, out);
      collectVars(a.then, out);
      collectVars(a.otherwise, out);
    })
    .with({ kind: 'call' }, (a) => collectVars(a.arg, out))
    .exhaustive();
}

/** Re-validate int/uint literal bounds at eval (parse defers this so unary `-` can build INT64_MIN). */
function evalLiteral(value: CelValue): Result<CelValue, string> {
  if (value.kind === 'int') return celInt(value.value);
  if (value.kind === 'uint') return celUint(value.value);
  return ok(value);
}

function lookup(
  name: string,
  paramTypes: ReadonlyMap<string, CelType>,
  context: CelContext,
): Result<CelValue, string> {
  const type = paramTypes.get(name);
  if (type === undefined) return err(`undeclared parameter "${name}"`);
  if (!context.has(name)) return err(`missing parameter "${name}"`);
  return coerceContextValue(name, context.get(name), type);
}

function applyUnary(op: '!' | '-', v: CelValue): Result<CelValue, string> {
  if (op === '!') {
    return v.kind === 'bool' ? ok(celBool(!v.value)) : err(`no such overload: !${typeName(v)}`);
  }
  return match(v)
    .with({ kind: 'int' }, (x) => celInt(-x.value))
    .with({ kind: 'double' }, (x) => ok(celDouble(-x.value)))
    .otherwise(() => err(`no such overload: -${typeName(v)}`));
}

// `&&`/`||` with cel-go's commutative error absorption: classify each operand as TRUE / FALSE / ERROR (a
// non-bool value counts as ERROR), then absorb — `false && <error>` → false, `true || <error>` → true.
type Tri = 'true' | 'false' | 'error';

function classify(r: Result<CelValue, string>): Tri {
  if (!r.ok) return 'error';
  if (r.value.kind === 'bool') return r.value.value ? 'true' : 'false';
  return 'error';
}

function evalLogical(
  op: '&&' | '||',
  left: Result<CelValue, string>,
  right: Result<CelValue, string>,
): Result<CelValue, string> {
  const lt = classify(left);
  const rt = classify(right);
  if (op === '&&') {
    if (lt === 'false' || rt === 'false') return ok(celBool(false));
    if (lt === 'true' && rt === 'true') return ok(celBool(true));
  } else {
    if (lt === 'true' || rt === 'true') return ok(celBool(true));
    if (lt === 'false' && rt === 'false') return ok(celBool(false));
  }
  if (!left.ok) return left;
  if (!right.ok) return right;
  return err(`no such overload: logical ${op} requires bool operands`);
}

function applyBinary(op: CelBinaryOp, l: CelValue, r: CelValue): Result<CelValue, string> {
  return (
    match(op)
      .with('+', () => evalAdd(l, r))
      .with('-', () => evalSub(l, r))
      .with('*', () => evalMul(l, r))
      .with('/', () => evalDiv(l, r))
      .with('%', () => evalMod(l, r))
      .with('==', () => evalEq(l, r))
      .with('!=', () => negateBool(evalEq(l, r)))
      .with(P.union('<', '<=', '>', '>='), (o) => evalOrder(o, l, r))
      // `&&`/`||` are handled by `evalLogical` before `applyBinary`; defensive, should be unreachable.
      .with(P.union('&&', '||'), () => err('internal: logical operator reached applyBinary'))
      .exhaustive()
  );
}

function negateBool(r: Result<CelValue, string>): Result<CelValue, string> {
  if (!r.ok) return r;
  return r.value.kind === 'bool' ? ok(celBool(!r.value.value)) : r;
}

function overloadErr(op: string, l: CelValue, r: CelValue): Result<never, string> {
  return err(`no such overload: ${typeName(l)} ${op} ${typeName(r)}`);
}

function evalAdd(l: CelValue, r: CelValue): Result<CelValue, string> {
  return match<[CelValue, CelValue]>([l, r])
    .with([{ kind: 'int' }, { kind: 'int' }], ([a, b]) => celInt(a.value + b.value))
    .with([{ kind: 'uint' }, { kind: 'uint' }], ([a, b]) => celUint(a.value + b.value))
    .with([{ kind: 'double' }, { kind: 'double' }], ([a, b]) => ok(celDouble(a.value + b.value)))
    .with([{ kind: 'string' }, { kind: 'string' }], ([a, b]) => ok(celString(a.value + b.value)))
    .with([{ kind: 'timestamp' }, { kind: 'duration' }], ([a, b]) => ok(celTimestamp(a.ms + b.ms)))
    .with([{ kind: 'duration' }, { kind: 'timestamp' }], ([a, b]) => ok(celTimestamp(a.ms + b.ms)))
    .with([{ kind: 'duration' }, { kind: 'duration' }], ([a, b]) => ok(celDuration(a.ms + b.ms)))
    .otherwise(() => overloadErr('+', l, r));
}

function evalSub(l: CelValue, r: CelValue): Result<CelValue, string> {
  return match<[CelValue, CelValue]>([l, r])
    .with([{ kind: 'int' }, { kind: 'int' }], ([a, b]) => celInt(a.value - b.value))
    .with([{ kind: 'uint' }, { kind: 'uint' }], ([a, b]) => celUint(a.value - b.value))
    .with([{ kind: 'double' }, { kind: 'double' }], ([a, b]) => ok(celDouble(a.value - b.value)))
    .with([{ kind: 'timestamp' }, { kind: 'timestamp' }], ([a, b]) => ok(celDuration(a.ms - b.ms)))
    .with([{ kind: 'timestamp' }, { kind: 'duration' }], ([a, b]) => ok(celTimestamp(a.ms - b.ms)))
    .with([{ kind: 'duration' }, { kind: 'duration' }], ([a, b]) => ok(celDuration(a.ms - b.ms)))
    .otherwise(() => overloadErr('-', l, r));
}

function evalMul(l: CelValue, r: CelValue): Result<CelValue, string> {
  return match<[CelValue, CelValue]>([l, r])
    .with([{ kind: 'int' }, { kind: 'int' }], ([a, b]) => celInt(a.value * b.value))
    .with([{ kind: 'uint' }, { kind: 'uint' }], ([a, b]) => celUint(a.value * b.value))
    .with([{ kind: 'double' }, { kind: 'double' }], ([a, b]) => ok(celDouble(a.value * b.value)))
    .otherwise(() => overloadErr('*', l, r));
}

function evalDiv(l: CelValue, r: CelValue): Result<CelValue, string> {
  return (
    match<[CelValue, CelValue]>([l, r])
      .with([{ kind: 'int' }, { kind: 'int' }], ([a, b]) =>
        b.value === 0n ? err('division by zero') : celInt(a.value / b.value),
      )
      .with([{ kind: 'uint' }, { kind: 'uint' }], ([a, b]) =>
        b.value === 0n ? err('division by zero') : celUint(a.value / b.value),
      )
      // double division by zero is IEEE-754 (±Inf / NaN) — NOT an error, matching cel-go/cel-js.
      .with([{ kind: 'double' }, { kind: 'double' }], ([a, b]) => ok(celDouble(a.value / b.value)))
      .otherwise(() => overloadErr('/', l, r))
  );
}

function evalMod(l: CelValue, r: CelValue): Result<CelValue, string> {
  return match<[CelValue, CelValue]>([l, r])
    .with([{ kind: 'int' }, { kind: 'int' }], ([a, b]) =>
      b.value === 0n ? err('modulus by zero') : celInt(a.value % b.value),
    )
    .with([{ kind: 'uint' }, { kind: 'uint' }], ([a, b]) =>
      b.value === 0n ? err('modulus by zero') : celUint(a.value % b.value),
    )
    .otherwise(() => overloadErr('%', l, r));
}

/** Equality requires the SAME type (cross-type → "no such overload"); `!=` negates. */
function evalEq(l: CelValue, r: CelValue): Result<CelValue, string> {
  if (l.kind !== r.kind) return overloadErr('==', l, r);
  return (
    match<[CelValue, CelValue]>([l, r])
      .with([{ kind: 'int' }, { kind: 'int' }], ([a, b]) => ok(celBool(a.value === b.value)))
      .with([{ kind: 'uint' }, { kind: 'uint' }], ([a, b]) => ok(celBool(a.value === b.value)))
      .with([{ kind: 'double' }, { kind: 'double' }], ([a, b]) => ok(celBool(a.value === b.value)))
      .with([{ kind: 'bool' }, { kind: 'bool' }], ([a, b]) => ok(celBool(a.value === b.value)))
      .with([{ kind: 'string' }, { kind: 'string' }], ([a, b]) => ok(celBool(a.value === b.value)))
      .with([{ kind: 'null' }, { kind: 'null' }], () => ok(celBool(true)))
      .with([{ kind: 'timestamp' }, { kind: 'timestamp' }], ([a, b]) => ok(celBool(a.ms === b.ms)))
      .with([{ kind: 'duration' }, { kind: 'duration' }], ([a, b]) => ok(celBool(a.ms === b.ms)))
      // `l.kind === r.kind` is guaranteed above, so the mixed-kind tuples are unreachable here.
      .otherwise(() => overloadErr('==', l, r))
  );
}

function evalOrder(op: OrderOp, l: CelValue, r: CelValue): Result<CelValue, string> {
  if (isNumeric(l) && isNumeric(r)) return ok(celBool(orderNumeric(op, l, r)));
  if (l.kind === 'string' && r.kind === 'string') {
    return ok(celBool(orderString(op, l.value, r.value)));
  }
  if (l.kind === 'timestamp' && r.kind === 'timestamp') {
    return ok(celBool(orderFloat(op, l.ms, r.ms)));
  }
  if (l.kind === 'duration' && r.kind === 'duration') {
    return ok(celBool(orderFloat(op, l.ms, r.ms)));
  }
  return overloadErr(op, l, r);
}

function isNumeric(v: CelValue): v is Extract<CelValue, { kind: 'int' | 'uint' | 'double' }> {
  return v.kind === 'int' || v.kind === 'uint' || v.kind === 'double';
}

/** Ordering of two numerics: exact (bigint) when both are integral; float64 when a double is involved (a
 * documented precision limit for magnitudes beyond 2^53 — the offline oracle cel-js shares it). */
function orderNumeric(
  op: OrderOp,
  l: Extract<CelValue, { kind: 'int' | 'uint' | 'double' }>,
  r: Extract<CelValue, { kind: 'int' | 'uint' | 'double' }>,
): boolean {
  if (l.kind !== 'double' && r.kind !== 'double') return orderBig(op, l.value, r.value);
  return orderFloat(op, asFloat(l), asFloat(r));
}

function asFloat(v: Extract<CelValue, { kind: 'int' | 'uint' | 'double' }>): number {
  return v.kind === 'double' ? v.value : Number(v.value);
}

function orderBig(op: OrderOp, a: bigint, b: bigint): boolean {
  return match(op)
    .with('<', () => a < b)
    .with('<=', () => a <= b)
    .with('>', () => a > b)
    .with('>=', () => a >= b)
    .exhaustive();
}

function orderFloat(op: OrderOp, a: number, b: number): boolean {
  return match(op)
    .with('<', () => a < b)
    .with('<=', () => a <= b)
    .with('>', () => a > b)
    .with('>=', () => a >= b)
    .exhaustive();
}

function orderString(op: OrderOp, a: string, b: string): boolean {
  return match(op)
    .with('<', () => a < b)
    .with('<=', () => a <= b)
    .with('>', () => a > b)
    .with('>=', () => a >= b)
    .exhaustive();
}
