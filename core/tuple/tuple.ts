// Parse / serialize / structurally compare tuples and subjects (CHECKLIST §3.1).
// Engine-owned parser — independent of conformance's (honest-oracle separation). Round-trips between
// the structured form (`@/tuple/types.ts`) and the canonical wire string `object#relation@subject`.

import { match } from 'ts-pattern';
import { err, ok, type Result } from '@/result.ts';
import type { ObjectRef, Subject, Tuple } from '@/tuple/types.ts';

export type ParseError = string;

/** Parse `<type>:<id>` (a concrete object). Wildcards and usersets are NOT valid objects. */
export function parseObjectRef(s: string): Result<ObjectRef, ParseError> {
  const colon = s.indexOf(':');
  if (colon <= 0 || colon === s.length - 1) {
    return err(`malformed object "${s}" (expected "<type>:<id>")`);
  }
  const type = s.slice(0, colon);
  const id = s.slice(colon + 1);
  if (id === '*' || id.includes('#') || id.includes(':')) {
    return err(`malformed object "${s}" (id must be a plain "<type>:<id>")`);
  }
  return ok({ type, id });
}

/** Parse a subject string into its structured form (direct / userset / wildcard — docs/03 §3). */
export function parseSubject(s: string): Result<Subject, ParseError> {
  const hash = s.indexOf('#');
  const head = hash === -1 ? s : s.slice(0, hash);
  const relation = hash === -1 ? undefined : s.slice(hash + 1);

  const colon = head.indexOf(':');
  if (colon <= 0 || colon === head.length - 1) {
    return err(`malformed subject "${s}" (expected "<type>:<id>")`);
  }
  const type = head.slice(0, colon);
  const id = head.slice(colon + 1);

  if (id === '*') {
    if (relation !== undefined) {
      return err(`malformed subject "${s}" (wildcard cannot carry a relation)`);
    }
    return ok({ kind: 'wildcard', type });
  }

  if (relation !== undefined) {
    if (relation.length === 0 || relation.includes('#')) {
      return err(`malformed subject "${s}" (bad userset relation)`);
    }
    return ok({ kind: 'userset', type, id, relation });
  }

  if (id.includes(':')) {
    return err(`malformed subject "${s}" (id contains ":")`);
  }
  return ok({ kind: 'direct', type, id });
}

/** Parse the canonical wire form `object#relation@subject` into a structured {@link Tuple}. */
export function parseTuple(s: string): Result<Tuple, ParseError> {
  const at = s.indexOf('@');
  if (at === -1) return err(`malformed tuple "${s}" (missing "@")`);
  const left = s.slice(0, at);
  const subjectStr = s.slice(at + 1);

  const hash = left.indexOf('#');
  if (hash === -1) return err(`malformed tuple "${s}" (missing "#" before relation)`);
  const objectStr = left.slice(0, hash);
  const relation = left.slice(hash + 1);
  if (relation.length === 0 || relation.includes('#') || relation.includes('@')) {
    return err(`malformed tuple "${s}" (bad relation)`);
  }

  const object = parseObjectRef(objectStr);
  if (!object.ok) return object;
  const subject = parseSubject(subjectStr);
  if (!subject.ok) return subject;

  return ok({ object: object.value, relation, subject: subject.value });
}

export const serializeObjectRef = (object: ObjectRef): string => `${object.type}:${object.id}`;

export function serializeSubject(subject: Subject): string {
  return match(subject)
    .with({ kind: 'direct' }, (s) => `${s.type}:${s.id}`)
    .with({ kind: 'userset' }, (s) => `${s.type}:${s.id}#${s.relation}`)
    .with({ kind: 'wildcard' }, (s) => `${s.type}:*`)
    .exhaustive();
}

export function serializeTuple(tuple: Tuple): string {
  return `${serializeObjectRef(tuple.object)}#${tuple.relation}@${serializeSubject(tuple.subject)}`;
}

/** Structural equality via canonical serialization (the serializers are injective). */
export const subjectsEqual = (a: Subject, b: Subject): boolean =>
  serializeSubject(a) === serializeSubject(b);

export const objectRefsEqual = (a: ObjectRef, b: ObjectRef): boolean =>
  serializeObjectRef(a) === serializeObjectRef(b);

export const tuplesEqual = (a: Tuple, b: Tuple): boolean => serializeTuple(a) === serializeTuple(b);
