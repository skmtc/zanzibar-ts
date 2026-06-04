// Script: import the consolidated corpus, lower DSL→JSON, filter to in-scope C1–C8 + valid cases,
// write conformance/corpus/imported.json (committed). Run from the repo root:
//   deno run --allow-read --allow-write --allow-env conformance/corpus/build-imported.ts
// (Reads the read-only clone ../openfga; never writes to it.)

import type { Stage, TestCase, TestSuite } from '@/ir/types.ts';
import type { OpenFgaJsonModel } from '@/ir/openfga-model.ts';
import { importConsolidated } from './import-consolidated.ts';
import { lowerModel } from '@/load/loader.ts';
import { validateAndLintSuite } from '@/ir/scope-lint.ts';
import { parseSubject } from '@/ir/subject.ts';
import { isCommonCore } from './scope.ts';

// OpenFGA validates request inputs and ERRORS on an invalid subject (undefined type, bad userset
// relation, malformed); our reference returns `false`. That "error vs false" divergence (matrix §5)
// is engine-specific, so cases with invalid assertion subjects are excluded from the common core.
function relationsByType(model: OpenFgaJsonModel): Map<string, ReadonlySet<string>> {
  const out = new Map<string, ReadonlySet<string>>();
  for (const def of model.type_definitions) {
    out.set(def.type, new Set(Object.keys(def.relations ?? {})));
  }
  return out;
}

function subjectResolvable(subject: string, rels: Map<string, ReadonlySet<string>>): boolean {
  const parsed = parseSubject(subject);
  if (!parsed.ok) return false;
  const s = parsed.value;
  if (!rels.has(s.type)) return false;
  return s.kind === 'userset' ? (rels.get(s.type)?.has(s.relation) ?? false) : true;
}

function assertionsResolvable(stages: readonly Stage[]): boolean {
  for (const stage of stages) {
    if (!('json' in stage.model)) return false;
    const rels = relationsByType(stage.model.json);
    for (const a of stage.checkAssertions ?? []) {
      if (!subjectResolvable(a.tuple.user, rels)) return false;
    }
    for (const a of stage.listObjectsAssertions ?? []) {
      if (!subjectResolvable(a.request.user, rels)) return false;
    }
  }
  return true;
}

const yamlPath = new URL(
  '../../../openfga/assets/tests/consolidated_1_1_tests.yaml',
  import.meta.url,
);
const imported = importConsolidated(await Deno.readTextFile(yamlPath));

// Cases testing matrix §5 EXCLUDED behaviours that aren't auto-detected from the model alone.
const EXCLUDED: Readonly<Record<string, string>> = {
  resolution_too_complex_throws_error: 'max-depth limit (matrix §5)',
  true_butnot_cycle_return_false: 'cycle via userset subject (matrix §5)',
};

const inScope: TestCase[] = [];
let lowerErrors = 0;
let outOfScope = 0;
let invalid = 0;
let modelEvolution = 0;
let validationCase = 0;
let excluded = 0;

for (const testCase of imported.tests) {
  if (EXCLUDED[testCase.name] !== undefined) {
    excluded += 1;
    continue;
  }
  let stages: Stage[];
  try {
    stages = testCase.stages.map((s) => ({ ...s, model: { json: lowerModel(s.model) } }));
  } catch {
    lowerErrors += 1; // modular / unsupported DSL
    continue;
  }
  if (!stages.every((s) => 'json' in s.model && isCommonCore(s.model.json))) {
    outOfScope += 1;
    continue;
  }
  // The runner loads one model per case; multi-stage model EVOLUTION isn't supported yet.
  const models = new Set(
    stages.map((s) => ('json' in s.model ? JSON.stringify(s.model.json) : '')),
  );
  if (models.size > 1) {
    modelEvolution += 1;
    continue;
  }
  if (!assertionsResolvable(stages)) {
    validationCase += 1; // invalid assertion subject → "error vs false" (matrix §5)
    continue;
  }
  const lowered: TestCase = { ...testCase, stages };
  if (!validateAndLintSuite({ tests: [lowered] }).ok) {
    invalid += 1;
    continue;
  }
  inScope.push(lowered);
}

const suite: TestSuite = { tests: inScope };
await Deno.writeTextFile(
  new URL('./imported.json', import.meta.url),
  `${JSON.stringify(suite, null, 2)}\n`,
);
console.log(
  `consolidated: ${imported.tests.length} importable → in-scope ${inScope.length} ` +
    `(outOfScope ${outOfScope}, modelEvolution ${modelEvolution}, validation ${validationCase}, ` +
    `excluded ${excluded}, invalid ${invalid}, lowerErrors ${lowerErrors})`,
);
