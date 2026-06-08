// CEL lexer (§15.4) — source string → token stream for the in-scope subset. Pure scanning; it recognizes
// punctuation that the subset FENCES (`. [ ] { }`) and lets the parser reject those with an `unsupported`
// message, so the fence has a precise diagnostic rather than a bare "unexpected character".

import { err, ok, type Result } from '@/result.ts';
import type { CelParseError } from '@/eval/cel/ast.ts';

/** Punctuation / operator lexemes the lexer emits verbatim (the parser interprets them). */
export type Punct =
  | '||'
  | '&&'
  | '=='
  | '!='
  | '<='
  | '>='
  | '<'
  | '>'
  | '!'
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '?'
  | ':'
  | '('
  | ')'
  | ','
  | '.'
  | '['
  | ']'
  | '{'
  | '}';

export type Token =
  | { readonly t: 'int'; readonly v: bigint }
  | { readonly t: 'uint'; readonly v: bigint }
  | { readonly t: 'double'; readonly v: number }
  | { readonly t: 'string'; readonly v: string }
  | { readonly t: 'ident'; readonly v: string }
  | { readonly t: 'punct'; readonly v: Punct }
  | { readonly t: 'eof' };

// Defensive bounds (DoS posture, docs/13). A real caveat expression is tiny.
const MAX_SOURCE_LENGTH = 100_000;
const MAX_NUMBER_LENGTH = 40;

const syntax = (message: string): CelParseError => ({ kind: 'syntax', message });

const TWO_CHAR: ReadonlyMap<string, Punct> = new Map([
  ['||', '||'],
  ['&&', '&&'],
  ['==', '=='],
  ['!=', '!='],
  ['<=', '<='],
  ['>=', '>='],
]);
const ONE_CHAR: ReadonlyMap<string, Punct> = new Map([
  ['<', '<'],
  ['>', '>'],
  ['!', '!'],
  ['+', '+'],
  ['-', '-'],
  ['*', '*'],
  ['/', '/'],
  ['%', '%'],
  ['?', '?'],
  [':', ':'],
  ['(', '('],
  [')', ')'],
  [',', ','],
  ['.', '.'],
  ['[', '['],
  [']', ']'],
  ['{', '{'],
  ['}', '}'],
]);

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isIdentStart = (c: string): boolean =>
  (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
const isIdentPart = (c: string): boolean => isIdentStart(c) || isDigit(c);
const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';

export function tokenize(src: string): Result<readonly Token[], CelParseError> {
  if (src.length > MAX_SOURCE_LENGTH) return err(syntax('expression too long'));
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (isDigit(c)) {
      const scanned = scanNumber(src, i);
      if (!scanned.ok) return scanned;
      tokens.push(scanned.value.token);
      i = scanned.value.next;
      continue;
    }
    if (c === '"' || c === "'") {
      const scanned = scanString(src, i);
      if (!scanned.ok) return scanned;
      tokens.push(scanned.value.token);
      i = scanned.value.next;
      continue;
    }
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < src.length && isIdentPart(src[j])) j++;
      tokens.push({ t: 'ident', v: src.slice(i, j) });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    const twoPunct = TWO_CHAR.get(two);
    if (twoPunct !== undefined) {
      tokens.push({ t: 'punct', v: twoPunct });
      i += 2;
      continue;
    }
    const onePunct = ONE_CHAR.get(c);
    if (onePunct !== undefined) {
      tokens.push({ t: 'punct', v: onePunct });
      i++;
      continue;
    }
    return err(syntax(`unexpected character "${c}"`));
  }
  tokens.push({ t: 'eof' });
  return ok(tokens);
}

interface Scanned {
  readonly token: Token;
  readonly next: number;
}

function scanNumber(src: string, start: number): Result<Scanned, CelParseError> {
  let i = start;
  while (i < src.length && isDigit(src[i])) i++;
  let isDouble = false;
  if (src[i] === '.' && isDigit(src[i + 1])) {
    isDouble = true;
    i++;
    while (i < src.length && isDigit(src[i])) i++;
  }
  if (src[i] === 'e' || src[i] === 'E') {
    isDouble = true;
    i++;
    if (src[i] === '+' || src[i] === '-') i++;
    if (!isDigit(src[i])) return err(syntax('malformed number: bad exponent'));
    while (i < src.length && isDigit(src[i])) i++;
  }
  const text = src.slice(start, i);
  if (text.length > MAX_NUMBER_LENGTH) return err(syntax('numeric literal too long'));
  if (!isDouble && (src[i] === 'u' || src[i] === 'U')) {
    i++;
    return ok({ token: { t: 'uint', v: BigInt(text) }, next: i });
  }
  if (isDouble) return ok({ token: { t: 'double', v: Number(text) }, next: i });
  return ok({ token: { t: 'int', v: BigInt(text) }, next: i });
}

const SIMPLE_ESCAPE: ReadonlyMap<string, string> = new Map([
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['b', '\b'],
  ['f', '\f'],
  ['v', '\v'],
  ['0', '\0'],
  ['\\', '\\'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['/', '/'],
]);

function scanString(src: string, start: number): Result<Scanned, CelParseError> {
  const quote = src[start];
  let i = start + 1;
  let out = '';
  while (i < src.length) {
    const c = src[i];
    if (c === quote) return ok({ token: { t: 'string', v: out }, next: i + 1 });
    if (c === '\\') {
      const e = src[i + 1];
      if (e === undefined) return err(syntax('unterminated escape in string'));
      if (e === 'u') {
        const hex = src.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return err(syntax('malformed \\u escape'));
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      const simple = SIMPLE_ESCAPE.get(e);
      if (simple === undefined) return err(syntax(`unknown escape "\\${e}"`));
      out += simple;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return err(syntax('unterminated string literal'));
}
