// Test-edge loader (CHECKLIST §1.2, docs/06-loader.md). The ONLY place DSL is parsed: lowers `{dsl}`
// stage models to `{json}` via @openfga/syntax-transformer (so our test models are byte-faithful to
// what OpenFGA ingests — verified by the round-trip test), then validation runs downstream.
// Lives in conformance (no @zanzibar-ts/core import).

import * as syntaxTransformer from '@openfga/syntax-transformer';
import { match, P } from 'ts-pattern';
import type { OpenFgaJsonModel } from '#ir/openfga-model.ts';
import type { ModelSource, TestSuite } from '#ir/types.ts';

/**
 * Lower OpenFGA DSL text → the JSON authorization model (the canonical core form).
 * The transformer's own types are looser than ours (e.g. `schema_version: string`, an all-optional
 * `Userset`); we round-trip through JSON to plain data and land it in our strict type. `JSON.parse`
 * yields `any` → assigned to a typed const (no explicit `any`, no `as`).
 */
export function lowerDsl(dsl: string): OpenFgaJsonModel {
  const model: OpenFgaJsonModel = JSON.parse(
    JSON.stringify(syntaxTransformer.transformer.transformDSLToJSONObject(dsl)),
  );
  return model;
}

export function lowerModel(model: ModelSource): OpenFgaJsonModel {
  return match(model)
    .with({ json: P.select() }, (json) => json)
    .with({ dsl: P.select() }, (dsl) => lowerDsl(dsl))
    .exhaustive();
}

/** Lower every stage model to `{ json }`, leaving tuples/assertions untouched. */
export function lowerSuite(suite: TestSuite): TestSuite {
  return {
    tests: suite.tests.map((testCase) => ({
      ...testCase,
      stages: testCase.stages.map((stage) => ({
        ...stage,
        model: { json: lowerModel(stage.model) },
      })),
    })),
  };
}
