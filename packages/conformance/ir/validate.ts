// Structural, engine-independent validation of a test-case IR suite (docs/03-ir-schema.md §7).
// Runs BEFORE any engine. Lives in conformance/ and must not import src/.
//
// Precondition: every stage model is already lowered to `{ json }`. DSL lowering is a separate
// test-edge step (it needs @openfga/syntax-transformer); a `{ dsl }` model here is itself an error.

import { match, P } from 'ts-pattern';
import type {
  ListObjectsAssertion,
  ModelSource,
  OpenFgaJsonModel,
  Stage,
  TestSuite,
  Tuple,
} from '#ir/types.ts';
import { parseObject, parseSubject } from '#ir/subject.ts';

export interface ValidationError {
  readonly case: string;
  readonly message: string;
}

export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly ValidationError[] };

type Push = (message: string) => void;

interface RelationIndex {
  readonly relations: ReadonlySet<string>;
  /** Relations with a non-empty `directly_related_user_types` — the storable/assignable ones (matrix §1). */
  readonly assignable: ReadonlySet<string>;
}

type ModelIndex = ReadonlyMap<string, RelationIndex>;

function indexModel(model: OpenFgaJsonModel): ModelIndex {
  const index = new Map<string, RelationIndex>();
  for (const def of model.type_definitions) {
    const relations = new Set<string>(Object.keys(def.relations ?? {}));
    const assignable = new Set<string>();
    const meta = def.metadata?.relations ?? {};
    for (const [rel, relMeta] of Object.entries(meta)) {
      if ((relMeta.directly_related_user_types?.length ?? 0) > 0) {
        assignable.add(rel);
      }
    }
    index.set(def.type, { relations, assignable });
  }
  return index;
}

function validateTuple(tuple: Tuple, index: ModelIndex, push: Push): void {
  match(parseObject(tuple.object))
    .with({ ok: false }, (r) => push(r.error))
    .with({ ok: true }, ({ value: obj }) => {
      const typeIndex = index.get(obj.type);
      if (typeIndex === undefined) {
        push(`tuple object type "${obj.type}" is not a defined type`);
        return;
      }
      if (!typeIndex.relations.has(tuple.relation)) {
        push(`tuple relation "${tuple.relation}" is not defined on type "${obj.type}"`);
      } else if (!typeIndex.assignable.has(tuple.relation)) {
        // Rule §7.4: cannot write a tuple to a purely-computed relation (matrix §1 invariant).
        push(
          `tuple written to purely-computed relation "${obj.type}#${tuple.relation}" ` +
            `(no directly_related_user_types)`,
        );
      }
      match(parseSubject(tuple.user))
        .with({ ok: false }, (r) => push(r.error))
        .with({ ok: true }, ({ value: subject }) => {
          if (!index.has(subject.type)) {
            push(`tuple subject type "${subject.type}" is not a defined type`);
          }
        })
        .exhaustive();
    })
    .exhaustive();
}

function validateAssertionRelation(
  objectRef: string,
  relation: string,
  label: string,
  index: ModelIndex,
  push: Push,
): void {
  match(parseObject(objectRef))
    .with({ ok: false }, (r) => push(`${label}: ${r.error}`))
    .with({ ok: true }, ({ value: obj }) => {
      const typeIndex = index.get(obj.type);
      if (typeIndex === undefined) {
        push(`${label}: object type "${obj.type}" is not a defined type`);
        return;
      }
      if (!typeIndex.relations.has(relation)) {
        push(`${label}: relation "${relation}" is not defined on type "${obj.type}"`);
      }
    })
    .exhaustive();
}

function validateListObjects(assertion: ListObjectsAssertion, index: ModelIndex, push: Push): void {
  const typeIndex = index.get(assertion.request.type);
  if (typeIndex === undefined) {
    push(`listObjects: type "${assertion.request.type}" is not a defined type`);
    return;
  }
  if (!typeIndex.relations.has(assertion.request.relation)) {
    push(
      `listObjects: relation "${assertion.request.relation}" is not defined on type "${assertion.request.type}"`,
    );
  }
}

function resolveJson(model: ModelSource): OpenFgaJsonModel | undefined {
  return match(model)
    .with({ json: P.select() }, (json) => json)
    .with({ dsl: P.any }, () => undefined)
    .exhaustive();
}

function validateStage(
  stage: Stage,
  fenced: TestSuite['tests'][number]['fenced'],
  push: Push,
): void {
  const json = resolveJson(stage.model);
  if (json === undefined) {
    push('stage model is DSL; lower it to JSON before validation');
    return;
  }

  // Rule §7.6: a model carrying conditions must be fenced as such.
  if (
    json.conditions !== undefined &&
    Object.keys(json.conditions).length > 0 &&
    fenced !== 'conditions'
  ) {
    push('model declares conditions but case is not fenced: "conditions"');
  }

  const index = indexModel(json);
  for (const tuple of stage.tuples) {
    validateTuple(tuple, index, push);
  }
  for (const a of stage.checkAssertions ?? []) {
    validateAssertionRelation(a.tuple.object, a.tuple.relation, 'check', index, push);
  }
  for (const a of stage.expandAssertions ?? []) {
    validateAssertionRelation(a.request.object, a.request.relation, 'expand', index, push);
  }
  for (const a of stage.listObjectsAssertions ?? []) {
    validateListObjects(a, index, push);
  }
}

export function validateSuite(suite: TestSuite): ValidationResult {
  const errors: ValidationError[] = [];
  const seen = new Set<string>();

  for (const testCase of suite.tests) {
    const push: Push = (message) => {
      errors.push({ case: testCase.name, message });
    };

    if (seen.has(testCase.name)) {
      push(`duplicate test case name "${testCase.name}"`);
    }
    seen.add(testCase.name);

    for (const stage of testCase.stages) {
      validateStage(stage, testCase.fenced, push);
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
