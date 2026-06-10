// §9.18 — corpus-completeness audit (docs/08 §4.4, blind spot B8). Measures the imported corpus's construct
// coverage against OpenFGA's published test suites, and GATES the constructs the §9.18 widening admitted so a
// regression to the old (stale) scope filter is caught.
//
// Audit findings (the two suites in the OpenFGA repo):
//   • consolidated_1_1_tests.yaml — 123 importable → 108 IN-SCOPE (was 41: a Phase-2.1 filter still excluded
//     TTU + wildcards even after Phase 4 / §8.8 added support). The 15 remaining are fenced with documented
//     reasons: cyclic schemas, wildcard×exclusion (validateAndLintSuite), max-depth + cycle-via-userset
//     (the EXCLUDED map), and invalid-subject "error vs false" (matrix §5). Admitting the rest surfaced — and
//     this run guards — two real TTU bugs (see core/eval/ttu-mixed-type.test.ts).
//   • abac_tests.yaml — 23 tests, ALL conditioned/contextual ⇒ 100% OUT of v1 scope (conditions / caveats,
//     CEL — matrix §4). Nothing in-scope to admit; measured 2026-06-08 (build-time, not gated here as it
//     needs the read-only clone).
//
// This test asserts construct PRESENCE over the committed imported.json (no perms), so the widening can't
// silently regress.

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import type { TestSuite } from '@zanzibar-ts/conformance/ir/types';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@zanzibar-ts/conformance/ir/openfga-model';
import importedJson from '@zanzibar-ts/conformance/corpus/imported.json' with { type: 'json' };
import { match, P } from 'ts-pattern';

const imported = importedJson as unknown as TestSuite;

const models = (suite: TestSuite): OpenFgaJsonModel[] =>
  suite.tests.flatMap((t) => t.stages.flatMap((s) => ('json' in s.model ? [s.model.json] : [])));

const anyRewrite = (m: OpenFgaJsonModel, pred: (n: OpenFgaUserset) => boolean): boolean =>
  m.type_definitions.some((def) => Object.values(def.relations ?? {}).some(pred));

const hasArrow = (n: OpenFgaUserset): boolean =>
  match(n)
    .with({ tupleToUserset: P._ }, () => true)
    .with({ union: P.select() }, (u) => u.child.some(hasArrow))
    .with({ intersection: P.select() }, (i) => i.child.some(hasArrow))
    .with({ difference: P.select() }, (d) => hasArrow(d.base) || hasArrow(d.subtract))
    .otherwise(() => false);

const hasExclusion = (n: OpenFgaUserset): boolean =>
  match(n)
    .with({ difference: P._ }, () => true)
    .with({ union: P.select() }, (u) => u.child.some(hasExclusion))
    .with({ intersection: P.select() }, (i) => i.child.some(hasExclusion))
    .otherwise(() => false);

const restrictionsOf = (m: OpenFgaJsonModel) =>
  m.type_definitions.flatMap((def) =>
    Object.values(def.metadata?.relations ?? {}).flatMap(
      (meta) => meta.directly_related_user_types ?? [],
    ),
  );

test('§9.18 audit: the widening admitted a substantial corpus (≥100 in-scope cases)', () => {
  assert(
    imported.tests.length >= 100,
    `imported corpus has only ${imported.tests.length} cases — the §9.18 widening regressed`,
  );
});

test('§9.18 audit: TTU arrows are present (Phase-4 construct the stale filter excluded)', () => {
  assert(
    models(imported).some((m) => anyRewrite(m, hasArrow)),
    'no TTU arrow in the corpus',
  );
});

test('§9.18 audit: typed wildcards are present (a construct the stale filter excluded)', () => {
  assert(
    models(imported).some((m) => restrictionsOf(m).some((r) => r.wildcard !== undefined)),
    'no typed wildcard in the corpus',
  );
});

test('§9.18 audit: userset type-restrictions are present (indirect-membership construct)', () => {
  assert(
    models(imported).some((m) => restrictionsOf(m).some((r) => r.relation !== undefined)),
    'no userset type-restriction in the corpus',
  );
});

test('§9.18 audit: model-evolution (multi-stage) cases are present (§8.8 construct)', () => {
  const evolving = imported.tests.filter(
    (t) =>
      new Set(t.stages.map((s) => ('json' in s.model ? JSON.stringify(s.model.json) : ''))).size >
      1,
  );
  assert(evolving.length > 0, 'no model-evolution case in the corpus');
});

test('§9.18 audit: the C8 exclusion core is still present (no construct lost in the widening)', () => {
  assert(
    models(imported).some((m) => anyRewrite(m, hasExclusion)),
    'no exclusion in the corpus',
  );
});
