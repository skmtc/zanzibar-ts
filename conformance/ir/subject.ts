// Structural parsing of IR subject and object strings (docs/03-ir-schema.md §3).
// conformance-local on purpose: the honest-oracle boundary forbids importing src/. src/tuple
// (Phase 3.1) carries its own parser for the engine side.

import type { Subject } from '@/ir/types.ts';

export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** Parse `<type>:<id>` (an object ref). Wildcards/usersets are not valid objects. */
export function parseObject(s: string): ParseResult<{ type: string; id: string }> {
  const colon = s.indexOf(':');
  if (colon <= 0 || colon === s.length - 1) {
    return { ok: false, error: `malformed object "${s}" (expected "<type>:<id>")` };
  }
  const type = s.slice(0, colon);
  const id = s.slice(colon + 1);
  if (id === '*' || id.includes('#') || id.includes(':')) {
    return { ok: false, error: `malformed object "${s}" (id must be a plain "<type>:<id>")` };
  }
  return { ok: true, value: { type, id } };
}

/**
 * Parse a subject string into its structured form. Three forms (docs/03 §3):
 *   "<type>:<id>"             → direct
 *   "<type>:<id>#<relation>"  → userset
 *   "<type>:*"                → wildcard
 */
export function parseSubject(s: string): ParseResult<Subject> {
  const hash = s.indexOf('#');
  const head = hash === -1 ? s : s.slice(0, hash);
  const relation = hash === -1 ? undefined : s.slice(hash + 1);

  const colon = head.indexOf(':');
  if (colon <= 0 || colon === head.length - 1) {
    return { ok: false, error: `malformed subject "${s}" (expected "<type>:<id>")` };
  }
  const type = head.slice(0, colon);
  const id = head.slice(colon + 1);

  if (id === '*') {
    if (relation !== undefined) {
      return { ok: false, error: `malformed subject "${s}" (wildcard cannot carry a relation)` };
    }
    return { ok: true, value: { kind: 'wildcard', type } };
  }

  if (relation !== undefined) {
    if (relation.length === 0 || relation.includes('#')) {
      return { ok: false, error: `malformed subject "${s}" (bad userset relation)` };
    }
    return { ok: true, value: { kind: 'userset', type, id, relation } };
  }

  if (id.includes(':')) {
    return { ok: false, error: `malformed subject "${s}" (id contains ":")` };
  }
  return { ok: true, value: { kind: 'direct', type, id } };
}
