// Import OpenFGA's consolidated_1_1_tests.yaml → our IR (CHECKLIST §2.1). Pure (string → IR); the
// file read + DSL lowering + scope filtering happen in build-imported.ts. listUsersAssertions are
// dropped (fenced, matrix §4). Models stay as `{ dsl }` here; the loader lowers them downstream.

import { parse } from '@std/yaml';
import type {
  CheckAssertion,
  ListObjectsAssertion,
  Stage,
  TestCase,
  TestSuite,
  Tuple,
} from '@/ir/types.ts';

function prop(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const arr = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const present = <T>(v: T | undefined): v is T => v !== undefined;

function toTuple(raw: unknown): Tuple | undefined {
  const object = str(prop(raw, 'object'));
  const relation = str(prop(raw, 'relation'));
  const user = str(prop(raw, 'user'));
  return object && relation && user ? { object, relation, user } : undefined;
}

function toCheck(raw: unknown): CheckAssertion | undefined {
  const tuple = toTuple(prop(raw, 'tuple'));
  if (tuple === undefined) return undefined;
  return { tuple, expectation: prop(raw, 'expectation') === true ? 'true' : 'false' };
}

function toListObjects(raw: unknown): ListObjectsAssertion | undefined {
  const request = prop(raw, 'request');
  const user = str(prop(request, 'user'));
  const type = str(prop(request, 'type'));
  const relation = str(prop(request, 'relation'));
  if (!user || !type || !relation) return undefined;
  const exp = prop(raw, 'expectation');
  const expectation = arr(exp).filter((x): x is string => typeof x === 'string'); // absent ⇒ []
  return { request: { user, type, relation }, expectation };
}

function toStage(raw: unknown): Stage | undefined {
  const model = str(prop(raw, 'model'));
  if (model === undefined) return undefined;
  return {
    model: { dsl: model },
    tuples: arr(prop(raw, 'tuples')).map(toTuple).filter(present),
    checkAssertions: arr(prop(raw, 'checkAssertions')).map(toCheck).filter(present),
    listObjectsAssertions: arr(prop(raw, 'listObjectsAssertions')).map(toListObjects).filter(
      present,
    ),
  };
}

/** Contextual tuples are a query-time feature outside the common core; such cases are dropped. */
function usesContextualTuples(rawCase: unknown): boolean {
  for (const stage of arr(prop(rawCase, 'stages'))) {
    if (prop(stage, 'contextualTuples') !== undefined) return true;
    for (const kind of ['checkAssertions', 'listObjectsAssertions', 'listUsersAssertions']) {
      for (const a of arr(prop(stage, kind))) {
        if (prop(a, 'contextualTuples') !== undefined) return true;
        if (prop(prop(a, 'request'), 'contextualTuples') !== undefined) return true;
      }
    }
  }
  return false;
}

export function importConsolidated(yaml: string): TestSuite {
  const doc = parse(yaml);
  const tests: TestCase[] = [];
  for (const raw of arr(prop(doc, 'tests'))) {
    const name = str(prop(raw, 'name'));
    if (name === undefined || usesContextualTuples(raw)) continue;
    const stages = arr(prop(raw, 'stages')).map(toStage).filter(present);
    if (stages.length > 0) tests.push({ name, stages });
  }
  return { tests };
}
