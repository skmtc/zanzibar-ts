// G2 — mutation testing on `core` (CHECKLIST §G2, activates now that the engine exists). The corpus
// is trustworthy only if it KILLS bugs: we seed semantic mutants into the model the engine resolves,
// replay the proven golden corpus (fixtures + curated + edge + imported + baked) through the
// ours-driver, and assert each mutant produces ≥1 golden failure (is "killed"). A control run asserts
// the UNMUTATED corpus is green — so a kill means the mutant, not a flaky corpus.
//
// Scope: this harness catalogs the rewrite-semantics mutants (union/intersection/exclusion/computed),
// where the *corpus* (not a targeted unit test) is the discriminator. Evaluator-internal mutants are
// killed by dedicated isolation tests instead: the depth off-by-one + cycle-fence mutants by
// `eval/traverse.test.ts`, the `[] ↔ error` tri-state mutant by `conformance/normalize/compare`.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import { match, P } from 'ts-pattern';
import type {
  OpenFgaJsonModel,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '@zanzibar-ts/model/openfga-model';
import type { ModelSource, Stage, TestCase, TestSuite } from '@zanzibar-ts/conformance/ir/types';
import type { BakedGoldens } from '@zanzibar-ts/conformance/golden/bake';
import { commonCoreFixtures } from '@zanzibar-ts/conformance/fixtures/common-core';
import { ttuFixtures } from '@zanzibar-ts/conformance/fixtures/ttu';
import { curatedScenarios } from '@zanzibar-ts/conformance/corpus/curated';
import { edgeCases } from '@zanzibar-ts/conformance/corpus/edge';
import { runGolden } from '@zanzibar-ts/conformance/run/runner';
import { ReferenceDriver } from '@zanzibar-ts/conformance/driver/reference';
import importedJson from '@zanzibar-ts/conformance/corpus/imported.json' with { type: 'json' };
import goldenJson from '@zanzibar-ts/conformance/golden/common-core.golden.json' with { type: 'json' };
import { OursDriver } from '#driver/ours.ts';

const imported = importedJson as unknown as TestSuite;
const baked = goldenJson as unknown as BakedGoldens;

// Every committed, lowered-to-JSON stream the engine is proven against.
const corpus: TestSuite = {
  tests: [
    ...commonCoreFixtures.map((f) => f.case),
    ...ttuFixtures.map((f) => f.case),
    ...curatedScenarios,
    ...edgeCases,
    ...imported.tests,
    ...baked.suite.tests,
  ],
};

// --- model mutators (transform every relation's rewrite) ----------------------------------------

type UsersetTransform = (node: OpenFgaUserset) => OpenFgaUserset;

function transformModel(json: OpenFgaJsonModel, t: UsersetTransform): OpenFgaJsonModel {
  const type_definitions: OpenFgaTypeDefinition[] = json.type_definitions.map((def) => {
    if (def.relations === undefined) return def;
    const relations: Record<string, OpenFgaUserset> = {};
    for (const [name, userset] of Object.entries(def.relations)) relations[name] = t(userset);
    return { ...def, relations };
  });
  return { ...json, type_definitions };
}

/** Recursively flip union ↔ intersection. */
const flipSetOps: UsersetTransform = (node) =>
  match(node)
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        intersection: { child: u.child.map(flipSetOps) },
      }),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        union: { child: i.child.map(flipSetOps) },
      }),
    )
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        difference: { base: flipSetOps(d.base), subtract: flipSetOps(d.subtract) },
      }),
    )
    .otherwise((n) => n);

/** Recursively drop the `subtract` of an exclusion (becomes the base only). */
const dropExclusionSubtract: UsersetTransform = (node) =>
  match(node)
    .with({ difference: P.select() }, (d): OpenFgaUserset => dropExclusionSubtract(d.base))
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        union: { child: u.child.map(dropExclusionSubtract) },
      }),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        intersection: { child: i.child.map(dropExclusionSubtract) },
      }),
    )
    .otherwise((n) => n);

/** Recursively swap an exclusion's base and subtract. */
const swapExclusion: UsersetTransform = (node) =>
  match(node)
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        difference: { base: swapExclusion(d.subtract), subtract: swapExclusion(d.base) },
      }),
    )
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        union: { child: u.child.map(swapExclusion) },
      }),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        intersection: { child: i.child.map(swapExclusion) },
      }),
    )
    .otherwise((n) => n);

/** Append a marker to every computed-userset relation name (points it at a non-existent relation). */
const repointComputed: UsersetTransform = (node) =>
  match(node)
    .with(
      { computedUserset: P.select() },
      (cu): OpenFgaUserset => ({
        computedUserset: { ...cu, relation: `${cu.relation}__mut` },
      }),
    )
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        union: { child: u.child.map(repointComputed) },
      }),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        intersection: { child: i.child.map(repointComputed) },
      }),
    )
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        difference: { base: repointComputed(d.base), subtract: repointComputed(d.subtract) },
      }),
    )
    .otherwise((n) => n);

function mutateStage(stage: Stage, t: UsersetTransform): Stage {
  if (!('json' in stage.model)) return stage; // already lowered to JSON in committed corpus
  const model: ModelSource = { json: transformModel(stage.model.json, t) };
  return { ...stage, model };
}

function mutateSuite(suite: TestSuite, t: UsersetTransform): TestSuite {
  const tests: TestCase[] = suite.tests.map((tc) => ({
    ...tc,
    stages: tc.stages.map((s) => mutateStage(s, t)),
  }));
  return { tests };
}

/** Recursively flip a TTU arrow's direction (swap tupleset ↔ computed relation). */
const flipArrow: UsersetTransform = (node) =>
  match(node)
    .with(
      { tupleToUserset: P.select() },
      (t): OpenFgaUserset => ({
        tupleToUserset: {
          tupleset: { relation: t.computedUserset.relation },
          computedUserset: { relation: t.tupleset.relation },
        },
      }),
    )
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        union: { child: u.child.map(flipArrow) },
      }),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        intersection: { child: i.child.map(flipArrow) },
      }),
    )
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        difference: { base: flipArrow(d.base), subtract: flipArrow(d.subtract) },
      }),
    )
    .otherwise((n) => n);

/** Recursively point a TTU arrow's tupleset at a non-existent relation. */
const breakTupleset: UsersetTransform = (node) =>
  match(node)
    .with(
      { tupleToUserset: P.select() },
      (t): OpenFgaUserset => ({
        tupleToUserset: {
          tupleset: { relation: `${t.tupleset.relation}__mut` },
          computedUserset: t.computedUserset,
        },
      }),
    )
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        union: { child: u.child.map(breakTupleset) },
      }),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        intersection: { child: i.child.map(breakTupleset) },
      }),
    )
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        difference: { base: breakTupleset(d.base), subtract: breakTupleset(d.subtract) },
      }),
    )
    .otherwise((n) => n);

/** Replace an exclusion with the UNION of its parts (base ∪ subtract instead of base \ subtract). */
const exclusionToUnion: UsersetTransform = (node) =>
  match(node)
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        union: { child: [exclusionToUnion(d.base), exclusionToUnion(d.subtract)] },
      }),
    )
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        union: { child: u.child.map(exclusionToUnion) },
      }),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        intersection: { child: i.child.map(exclusionToUnion) },
      }),
    )
    .otherwise((n) => n);

/** Weaken an intersection to its FIRST child only (drops the conjunction → admits too many). */
const intersectionToFirst: UsersetTransform = (node) =>
  match(node)
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset =>
        i.child[0] === undefined ? { intersection: i } : intersectionToFirst(i.child[0]),
    )
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        union: { child: u.child.map(intersectionToFirst) },
      }),
    )
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        difference: {
          base: intersectionToFirst(d.base),
          subtract: intersectionToFirst(d.subtract),
        },
      }),
    )
    .otherwise((n) => n);

/** Collapse a union to its FIRST child only (drops alternative grant paths → admits too few). */
const unionToFirst: UsersetTransform = (node) =>
  match(node)
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => (u.child[0] === undefined ? { union: u } : unionToFirst(u.child[0])),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        intersection: { child: i.child.map(unionToFirst) },
      }),
    )
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        difference: { base: unionToFirst(d.base), subtract: unionToFirst(d.subtract) },
      }),
    )
    .otherwise((n) => n);

/** Point a TTU arrow's COMPUTED userset at the tupleset relation (a different arrow miswiring). */
const repointArrowComputed: UsersetTransform = (node) =>
  match(node)
    .with(
      { tupleToUserset: P.select() },
      (t): OpenFgaUserset => ({
        tupleToUserset: {
          tupleset: t.tupleset,
          computedUserset: { relation: `${t.computedUserset.relation}__mut` },
        },
      }),
    )
    .with(
      { union: P.select() },
      (u): OpenFgaUserset => ({
        union: { child: u.child.map(repointArrowComputed) },
      }),
    )
    .with(
      { intersection: P.select() },
      (i): OpenFgaUserset => ({
        intersection: { child: i.child.map(repointArrowComputed) },
      }),
    )
    .with(
      { difference: P.select() },
      (d): OpenFgaUserset => ({
        difference: {
          base: repointArrowComputed(d.base),
          subtract: repointArrowComputed(d.subtract),
        },
      }),
    )
    .otherwise((n) => n);

const CATALOG: readonly { readonly name: string; readonly mutate: UsersetTransform }[] = [
  { name: 'flip union↔intersection', mutate: flipSetOps },
  { name: 'drop exclusion subtract', mutate: dropExclusionSubtract },
  { name: 'swap exclusion base/subtract', mutate: swapExclusion },
  { name: 'exclusion → union (base ∪ subtract)', mutate: exclusionToUnion },
  { name: 'intersection → first child', mutate: intersectionToFirst },
  { name: 'union → first child', mutate: unionToFirst },
  { name: 'repoint computed userset', mutate: repointComputed },
  { name: 'flip TTU arrow direction', mutate: flipArrow },
  { name: 'break TTU tupleset relation', mutate: breakTupleset },
  { name: 'repoint TTU computed relation', mutate: repointArrowComputed },
];

test('G2 control: the unmutated corpus is golden-green through ours', async () => {
  const report = await runGolden(corpus, new OursDriver());
  assertEquals(report.failures, []);
});

test('G2: every catalogued mutant is killed by the corpus (score = 100%)', async () => {
  let killed = 0;
  for (const mutant of CATALOG) {
    const report = await runGolden(mutateSuite(corpus, mutant.mutate), new OursDriver());
    assert(report.failures.length > 0, `mutant SURVIVED (corpus does not kill it): ${mutant.name}`);
    killed += 1;
  }
  assertEquals(killed, CATALOG.length); // mutation score = killed / total = 100%
});

// Mutate the REFERENCE too (CHECKLIST §8.6): the brute-force reference is the oracle the property/
// stateful/exhaustive lanes lean on, so a corpus that only kills *ours* bugs would leave the reference
// unguarded. The goldens are OpenFGA-baked (engine-independent truth), so replaying a mutated model
// through the reference must ALSO fail — proving the corpus catches a reference-side regression, not
// just an engine-side one.
test('G2 control (reference): the unmutated corpus is golden-green through the reference', async () => {
  const report = await runGolden(corpus, new ReferenceDriver());
  assertEquals(report.failures, []);
});

test('G2 (reference): every catalogued mutant is killed through the reference too', async () => {
  let killed = 0;
  for (const mutant of CATALOG) {
    const report = await runGolden(mutateSuite(corpus, mutant.mutate), new ReferenceDriver());
    assert(report.failures.length > 0, `mutant SURVIVED the reference: ${mutant.name}`);
    killed += 1;
  }
  assertEquals(killed, CATALOG.length);
});
