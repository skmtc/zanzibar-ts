// CEL parser (§15.4) — tokens → `CelAst` for the in-scope subset, with precedence:
//   ?:  <  ||  <  &&  <  (== != < <= > >=)  <  (+ -)  <  (* / %)  <  unary(! -)  <  primary
// Out-of-subset constructs (member access `.`, indexing `[`, map/list literals, `in`, functions other than
// timestamp/duration) are rejected as `unsupported` — the fence signal that makes `buildModel` reject the
// model fail-closed (docs/13 §15). Recursion is depth-bounded (parser stack) and the result tree is
// depth-checked by the caller (`parseCel`), so neither parse nor the later tree-walk can overflow.

import { match } from 'ts-pattern';
import { err, ok, type Result } from '#result.ts';
import type { CelAst, CelBinaryOp, CelParseError } from '#eval/cel/ast.ts';
import type { Punct, Token } from '#eval/cel/lexer.ts';
import { celBool, celDouble, celNull, celString } from '#eval/cel/value.ts';

export const MAX_CEL_DEPTH = 256;

const REL_OPS: ReadonlyMap<Punct, CelBinaryOp> = new Map([
  ['==', '=='],
  ['!=', '!='],
  ['<', '<'],
  ['<=', '<='],
  ['>', '>'],
  ['>=', '>='],
]);

const MUL_OPS: ReadonlyMap<Punct, CelBinaryOp> = new Map([
  ['*', '*'],
  ['/', '/'],
  ['%', '%'],
]);

class CelSyntaxError extends Error {
  constructor(readonly info: CelParseError) {
    super(info.message);
  }
}

class Parser {
  private pos = 0;
  private depth = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  parse(): CelAst {
    const expr = this.expr();
    const tail = this.peek();
    if (tail.t === 'ident' && tail.v === 'in') {
      this.fail('unsupported', '`in` membership is out of the subset');
    }
    if (tail.t !== 'eof') this.fail('syntax', `unexpected trailing input near "${describe(tail)}"`);
    return expr;
  }

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private advance(): Token {
    return this.tokens[this.pos++];
  }

  private isPunct(v: Punct): boolean {
    const t = this.peek();
    return t.t === 'punct' && t.v === v;
  }

  private expectPunct(v: Punct): void {
    if (!this.isPunct(v)) this.fail('syntax', `expected "${v}"`);
    this.advance();
  }

  private fail(kind: 'syntax' | 'unsupported', message: string): never {
    throw new CelSyntaxError({ kind, message });
  }

  // A recursion-depth guard for the parser's own stack (nested parens / unary chains). The result tree's
  // total depth is independently checked by `parseCel` so the evaluator's walk is also bounded.
  private guarded<T>(body: () => T): T {
    if (++this.depth > MAX_CEL_DEPTH) this.fail('syntax', 'expression nests too deeply');
    try {
      return body();
    } finally {
      this.depth--;
    }
  }

  private expr(): CelAst {
    return this.guarded(() => this.ternary());
  }

  private ternary(): CelAst {
    const cond = this.or();
    if (this.isPunct('?')) {
      this.advance();
      const then = this.expr();
      this.expectPunct(':');
      const otherwise = this.expr();
      // oxlint-disable-next-line no-thenable -- `then` is the ternary AST field (discriminated by `kind`, never awaited)
      return { kind: 'ternary', cond, then, otherwise };
    }
    return cond;
  }

  private or(): CelAst {
    let left = this.and();
    while (this.isPunct('||')) {
      this.advance();
      left = { kind: 'binary', op: '||', left, right: this.and() };
    }
    return left;
  }

  private and(): CelAst {
    let left = this.relational();
    while (this.isPunct('&&')) {
      this.advance();
      left = { kind: 'binary', op: '&&', left, right: this.relational() };
    }
    return left;
  }

  private relational(): CelAst {
    let left = this.additive();
    for (let op = this.opFrom(REL_OPS); op !== undefined; op = this.opFrom(REL_OPS)) {
      this.advance();
      left = { kind: 'binary', op, left, right: this.additive() };
    }
    return left;
  }

  private additive(): CelAst {
    let left = this.multiplicative();
    while (this.isPunct('+') || this.isPunct('-')) {
      const op: CelBinaryOp = this.isPunct('+') ? '+' : '-';
      this.advance();
      left = { kind: 'binary', op, left, right: this.multiplicative() };
    }
    return left;
  }

  private multiplicative(): CelAst {
    let left = this.unary();
    for (let op = this.opFrom(MUL_OPS); op !== undefined; op = this.opFrom(MUL_OPS)) {
      this.advance();
      left = { kind: 'binary', op, left, right: this.unary() };
    }
    return left;
  }

  /** If the next token is one of `ops`, return its mapped operator (without consuming); else `undefined`. */
  private opFrom(ops: ReadonlyMap<Punct, CelBinaryOp>): CelBinaryOp | undefined {
    const t = this.peek();
    return t.t === 'punct' ? ops.get(t.v) : undefined;
  }

  private unary(): CelAst {
    if (this.isPunct('!')) {
      this.advance();
      return this.guarded(() => ({ kind: 'unary', op: '!', operand: this.unary() }));
    }
    if (this.isPunct('-')) {
      this.advance();
      return this.guarded(() => foldNegate(this.unary()));
    }
    return this.postfix();
  }

  /** A primary followed by a FENCED postfix operator (`.member`, `[index]`) → `unsupported`. */
  private postfix(): CelAst {
    const primary = this.primary();
    if (this.isPunct('.')) {
      this.fail(
        'unsupported',
        'member access / member functions (e.g. `.matches`) are out of the subset',
      );
    }
    if (this.isPunct('[')) {
      this.fail('unsupported', 'indexing `a[k]` is out of the subset');
    }
    return primary;
  }

  private primary(): CelAst {
    const t = this.advance();
    return match(t)
      .with({ t: 'int' }, (tk): CelAst => ({ kind: 'lit', value: { kind: 'int', value: tk.v } }))
      .with({ t: 'uint' }, (tk): CelAst => ({ kind: 'lit', value: { kind: 'uint', value: tk.v } }))
      .with({ t: 'double' }, (tk): CelAst => ({ kind: 'lit', value: celDouble(tk.v) }))
      .with({ t: 'string' }, (tk): CelAst => ({ kind: 'lit', value: celString(tk.v) }))
      .with({ t: 'ident' }, (tk) => this.identOrCall(tk.v))
      .with({ t: 'punct', v: '(' }, (): CelAst => {
        const inner = this.expr();
        this.expectPunct(')');
        return inner;
      })
      .with(
        { t: 'punct', v: '[' },
        (): never => this.fail('unsupported', 'list literals are out of the subset'),
      )
      .with(
        { t: 'punct', v: '{' },
        (): never => this.fail('unsupported', 'map literals are out of the subset'),
      )
      .otherwise((tk): never => this.fail('syntax', `unexpected "${describe(tk)}"`));
  }

  /** A bare identifier: a keyword literal (`true`/`false`/`null`), a fenced keyword (`in`), an in-subset call
   * (`timestamp(...)`/`duration(...)`), an out-of-subset function call (`unsupported`), or a parameter. */
  private identOrCall(name: string): CelAst {
    if (name === 'true') return { kind: 'lit', value: celBool(true) };
    if (name === 'false') return { kind: 'lit', value: celBool(false) };
    if (name === 'null') return { kind: 'lit', value: celNull };
    if (name === 'in') this.fail('unsupported', '`in` membership is out of the subset');
    if (this.isPunct('(')) {
      if (name !== 'timestamp' && name !== 'duration') {
        this.fail(
          'unsupported',
          `function "${name}(…)" is out of the subset (only timestamp()/duration())`,
        );
      }
      this.advance();
      const arg = this.expr();
      this.expectPunct(')');
      return { kind: 'call', callee: name, arg };
    }
    return { kind: 'ident', name };
  }
}

/** Fold unary `-` over a numeric literal into a single negative literal. This is the ONLY way to express
 * `INT64_MIN` (its magnitude `2^63` exceeds `INT64_MAX`, so it is only valid once negated); the eval-time
 * range check on int literals then passes for the folded value and rejects a bare out-of-range positive. */
function foldNegate(operand: CelAst): CelAst {
  if (operand.kind === 'lit') {
    if (operand.value.kind === 'int') {
      return { kind: 'lit', value: { kind: 'int', value: -operand.value.value } };
    }
    if (operand.value.kind === 'double') {
      return { kind: 'lit', value: celDouble(-operand.value.value) };
    }
  }
  return { kind: 'unary', op: '-', operand };
}

function describe(t: Token): string {
  return match(t)
    .with({ t: 'int' }, (tk) => `${tk.v}`)
    .with({ t: 'uint' }, (tk) => `${tk.v}u`)
    .with({ t: 'double' }, (tk) => `${tk.v}`)
    .with({ t: 'string' }, () => 'string literal')
    .with({ t: 'ident' }, (tk) => tk.v)
    .with({ t: 'punct' }, (tk) => tk.v)
    .with({ t: 'eof' }, () => 'end of input')
    .exhaustive();
}

export function parse(tokens: readonly Token[]): Result<CelAst, CelParseError> {
  try {
    return ok(new Parser(tokens).parse());
  } catch (e) {
    if (e instanceof CelSyntaxError) return err(e.info);
    throw e;
  }
}
