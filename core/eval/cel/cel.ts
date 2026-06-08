// CEL public surface (§15.4) — the in-scope subset's parse + evaluate entry points. The hand-rolled
// lexer → Pratt-style parser → typed tree-walker (no JS `eval`/`Function`; docs/13 risk posture).
//
//   parseCel(expr)  → Result<CelAst, CelParseError>   (done ONCE per condition at `buildModel`)
//   evalCel(ast, …) → Result<CelValue, string>        (done per request)
//   evalCondition(ast, …) → Result<boolean, string>   (the engine's bool-coercing use)
//
// The bundled engine path reaches CEL through here. The cel-js dev-oracle (§15.4 triple-oracle) is imported
// ONLY by `cel-differential.test.ts`, never by this module — so the shipped bundle never pulls it in.

import { match } from 'ts-pattern';
import { err, ok, type Result } from '@/result.ts';
import type { CelAst, CelParseError } from '@/eval/cel/ast.ts';
import { tokenize } from '@/eval/cel/lexer.ts';
import { MAX_CEL_DEPTH, parse } from '@/eval/cel/parser.ts';

export type { CelAst, CelParseError } from '@/eval/cel/ast.ts';
export type { CelValue } from '@/eval/cel/value.ts';
export type { CelContext } from '@/eval/cel/eval.ts';
export { evalCel, evalCondition, freeVariables } from '@/eval/cel/eval.ts';
export { MAX_CEL_DEPTH } from '@/eval/cel/parser.ts';

/** Parse an in-scope CEL expression. Out-of-subset constructs yield `{kind:'unsupported'}` (the fence
 * signal); malformed input yields `{kind:'syntax'}`. The resulting tree's total depth is bounded by
 * {@link MAX_CEL_DEPTH}, so the evaluator's later walk cannot overflow. */
export function parseCel(expr: string): Result<CelAst, CelParseError> {
  const tokens = tokenize(expr);
  if (!tokens.ok) return tokens;
  const parsed = parse(tokens.value);
  if (!parsed.ok) return parsed;
  // The parser bounds its OWN recursion (nested parens / unary), but a long flat chain (`a + a + …`) builds
  // a deep left-leaning tree iteratively; reject it here so the tree-walking evaluator stays within budget.
  if (astTooDeep(parsed.value, MAX_CEL_DEPTH)) {
    return err({ kind: 'syntax', message: 'expression nests too deeply' });
  }
  return ok(parsed.value);
}

/** True if `node` is deeper than `remaining` allows. Recurses at most `remaining + 1` levels along any
 * path before returning, so it is safe on arbitrarily-deep input — the same early-stop discipline as
 * `buildModel`'s `rewriteTooDeep` (§9.20a). */
function astTooDeep(node: CelAst, remaining: number): boolean {
  if (remaining < 0) return true;
  return match(node)
    .with({ kind: 'lit' }, () => false)
    .with({ kind: 'ident' }, () => false)
    .with({ kind: 'unary' }, (n) => astTooDeep(n.operand, remaining - 1))
    .with({ kind: 'call' }, (n) => astTooDeep(n.arg, remaining - 1))
    .with(
      { kind: 'binary' },
      (n) => astTooDeep(n.left, remaining - 1) || astTooDeep(n.right, remaining - 1),
    )
    .with(
      { kind: 'ternary' },
      (n) =>
        astTooDeep(n.cond, remaining - 1) ||
        astTooDeep(n.then, remaining - 1) ||
        astTooDeep(n.otherwise, remaining - 1),
    )
    .exhaustive();
}
