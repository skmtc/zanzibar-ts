// The parsed CEL abstract syntax tree (§15.4). A condition expression is parsed ONCE at `buildModel`
// (`parseCel`) and the resulting `CelAst` is stored on the `ConditionDef`; the evaluator (`evalCel`) then
// walks it many times per request. The tree is a tagged union — no JS `eval`/`Function`, the only code that
// runs is the tree-walker (risk posture, docs/13).
//
// Pure leaf types: no imports beyond the `CelValue` literal payload, so `@/model/types.ts` can reference
// `CelAst` on `ConditionDef` without a dependency cycle.

import type { CelValue } from '#eval/cel/value.ts';

/** Binary operators in the in-scope subset. (`&&`/`||` carry cel-go's error-absorbing semantics — see eval.) */
export type CelBinaryOp =
  | '||'
  | '&&'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '+'
  | '-'
  | '*'
  | '/'
  | '%';

/** Unary operators in the in-scope subset: logical `!` and numeric negation `-`. */
export type CelUnaryOp = '!' | '-';

/** The only call targets in the subset: the `timestamp(<string>)` / `duration(<string>)` constructors. */
export type CelCallee = 'timestamp' | 'duration';

/** The parsed CEL expression tree — a tagged union the evaluator tree-walks (no JS `eval`). */
export type CelAst =
  | { readonly kind: 'lit'; readonly value: CelValue }
  | { readonly kind: 'ident'; readonly name: string }
  | { readonly kind: 'unary'; readonly op: CelUnaryOp; readonly operand: CelAst }
  | {
      readonly kind: 'binary';
      readonly op: CelBinaryOp;
      readonly left: CelAst;
      readonly right: CelAst;
    }
  | {
      readonly kind: 'ternary';
      readonly cond: CelAst;
      readonly then: CelAst;
      readonly otherwise: CelAst;
    }
  | { readonly kind: 'call'; readonly callee: CelCallee; readonly arg: CelAst };

/** A parse failure. `kind` lets `buildModel` map it to the right error category: a genuinely malformed
 * expression is `validation`; a recognized-but-out-of-subset construct (member access, macros, `in`,
 * indexing, list/map literals, unknown functions) is `unsupported` — the fence signal (docs/13 §15). */
export interface CelParseError {
  /** `syntax` for a malformed expression; `unsupported` for an out-of-subset construct (the fence signal). */
  readonly kind: 'syntax' | 'unsupported';
  /** A human-readable description of the parse failure. */
  readonly message: string;
}
