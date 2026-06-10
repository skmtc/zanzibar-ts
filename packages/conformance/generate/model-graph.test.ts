// §9.10 — the grammar-based arbitrary model-graph generator. Two guarantees, both offline:
//   (1) STRUCTURAL COHERENCE — every generated model resolves its internal references (computed/tupleset
//       name an owner relation; restrictions name declared types/relations) and honours assignable ⇔ `this`.
//       This is what makes each graph a genuine §9.11 acceptance CANDIDATE rather than trivial garbage.
//   (2) GRAMMAR COVERAGE — over a fixed-seed sample the generator actually REACHES the interesting regions:
//       multi-type graphs, arrows, nested set-ops, intersection, difference, userset + wildcard
//       restrictions, AND computed-userset cycles (the "potential loop" straddle §9.11 turns on). A
//       generator that never emits these would make the acceptance differential vacuous.
// Honest-oracle: imports only the generator + model types (no `@zanzibar-ts/core`).

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import { match, P } from 'ts-pattern';
import {
  arbModelGraph,
  containsThis,
  OBJECT_TYPES,
  RELATION_NAMES,
} from '#generate/model-graph.ts';
import type { OpenFgaJsonModel, OpenFgaTypeDefinition, OpenFgaUserset } from '#ir/openfga-model.ts';

// --- traversal helpers (the test's own walker — kept independent of the generator's internals) --------

/** Computed-userset relations referenced anywhere in a rewrite (NOT through arrows / `this`). */
function computedRefs(node: OpenFgaUserset): string[] {
  return match(node)
    .with({ this: P._ }, () => [])
    .with({ computedUserset: P.select() }, (c) => [c.relation])
    .with({ tupleToUserset: P._ }, () => []) // the arrow target is resolved on the FOLLOWED type, not here
    .with({ union: P.select() }, (u) => u.child.flatMap(computedRefs))
    .with({ intersection: P.select() }, (i) => i.child.flatMap(computedRefs))
    .with({ difference: P.select() }, (d) => [...computedRefs(d.base), ...computedRefs(d.subtract)])
    .exhaustive();
}

/** Tupleset (arrow source) relations referenced — these MUST be owner relations. */
function tuplesetRefs(node: OpenFgaUserset): string[] {
  return match(node)
    .with({ this: P._ }, () => [])
    .with({ computedUserset: P._ }, () => [])
    .with({ tupleToUserset: P.select() }, (t) => [t.tupleset.relation])
    .with({ union: P.select() }, (u) => u.child.flatMap(tuplesetRefs))
    .with({ intersection: P.select() }, (i) => i.child.flatMap(tuplesetRefs))
    .with({ difference: P.select() }, (d) => [...tuplesetRefs(d.base), ...tuplesetRefs(d.subtract)])
    .exhaustive();
}

const hasArrow = (node: OpenFgaUserset): boolean =>
  match(node)
    .with({ tupleToUserset: P._ }, () => true)
    .with({ union: P.select() }, (u) => u.child.some(hasArrow))
    .with({ intersection: P.select() }, (i) => i.child.some(hasArrow))
    .with({ difference: P.select() }, (d) => hasArrow(d.base) || hasArrow(d.subtract))
    .otherwise(() => false);

const hasOp = (node: OpenFgaUserset, key: 'union' | 'intersection' | 'difference'): boolean =>
  match(node)
    .with({ union: P.select() }, (u) => key === 'union' || u.child.some((c) => hasOp(c, key)))
    .with(
      { intersection: P.select() },
      (i) => key === 'intersection' || i.child.some((c) => hasOp(c, key)),
    )
    .with(
      { difference: P.select() },
      (d) => key === 'difference' || hasOp(d.base, key) || hasOp(d.subtract, key),
    )
    .otherwise(() => false);

/** A set-op directly nested inside another set-op (rewrite depth ≥ 2). */
const hasNesting = (node: OpenFgaUserset): boolean => {
  const childIsOp = (c: OpenFgaUserset): boolean =>
    match(c)
      .with({ union: P._ }, () => true)
      .with({ intersection: P._ }, () => true)
      .with({ difference: P._ }, () => true)
      .otherwise(() => false);
  return match(node)
    .with({ union: P.select() }, (u) => u.child.some(childIsOp) || u.child.some(hasNesting))
    .with({ intersection: P.select() }, (i) => i.child.some(childIsOp) || i.child.some(hasNesting))
    .with(
      { difference: P.select() },
      (d) =>
        childIsOp(d.base) || childIsOp(d.subtract) || hasNesting(d.base) || hasNesting(d.subtract),
    )
    .otherwise(() => false);
};

const objectTypeDefs = (model: OpenFgaJsonModel): OpenFgaTypeDefinition[] =>
  model.type_definitions.filter((t) => t.type !== 'user');

/** Does this type's computed-userset reference graph loop? (OpenFGA's "potential loop" rejection follows
 * exactly these edges; ours accepts + resolves soundly post-§9.3a — the §9.11 straddle.) */
function hasComputedCycle(def: OpenFgaTypeDefinition): boolean {
  const edges = new Map<string, string[]>();
  for (const [name, rewrite] of Object.entries(def.relations ?? {})) {
    edges.set(name, computedRefs(rewrite));
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const walk = (rel: string): boolean => {
    if (visiting.has(rel)) return true;
    if (done.has(rel)) return false;
    visiting.add(rel);
    for (const next of edges.get(rel) ?? []) {
      if (edges.has(next) && walk(next)) return true;
    }
    visiting.delete(rel);
    done.add(rel);
    return false;
  };
  return [...edges.keys()].some(walk);
}

// --- (1) structural coherence ------------------------------------------------------------------------

/** Returns the list of structural violations in a model (empty ⇒ a coherent §9.11 candidate). */
function structuralProblems(model: OpenFgaJsonModel): string[] {
  const problems: string[] = [];
  const declaredTypes = new Set(model.type_definitions.map((t) => t.type));
  const relsOf = (type: string): Set<string> => {
    const def = model.type_definitions.find((t) => t.type === type);
    return new Set(Object.keys(def?.relations ?? {}));
  };

  if (!declaredTypes.has('user')) problems.push('missing terminal `user` type');
  if (objectTypeDefs(model).length < 1) problems.push('no object type declared');

  for (const def of objectTypeDefs(model)) {
    const ownerRels = relsOf(def.type);
    for (const [name, rewrite] of Object.entries(def.relations ?? {})) {
      for (const c of computedRefs(rewrite)) {
        if (!ownerRels.has(c)) problems.push(`${def.type}#${name}: dangling computed ref "${c}"`);
      }
      for (const ts of tuplesetRefs(rewrite)) {
        if (!ownerRels.has(ts)) problems.push(`${def.type}#${name}: dangling tupleset "${ts}"`);
      }
      // assignable ⇔ `this`
      const restrictions = def.metadata?.relations?.[name]?.directly_related_user_types ?? [];
      if (containsThis(rewrite) !== restrictions.length > 0) {
        problems.push(`${def.type}#${name}: assignable ⇎ this`);
      }
      for (const r of restrictions) {
        if (!declaredTypes.has(r.type)) {
          problems.push(`${def.type}#${name}: restriction type "${r.type}" undeclared`);
        } else if (r.relation !== undefined && !relsOf(r.type).has(r.relation)) {
          problems.push(
            `${def.type}#${name}: userset restriction "${r.type}#${r.relation}" dangling`,
          );
        }
      }
    }
  }
  return problems;
}

const SAMPLE = fc.sample(arbModelGraph, { numRuns: 800, seed: 0x9105 });

test('§9.10 every generated model is STRUCTURALLY COHERENT (a genuine acceptance candidate)', () => {
  for (const model of SAMPLE) {
    const problems = structuralProblems(model);
    assert(
      problems.length === 0,
      `structural violations in\n${JSON.stringify(model, null, 2)}\n→ ${problems.join('; ')}`,
    );
  }
});

test('§9.10 schema/shape: 1.1, terminal user, 1–4 object types, named from the pools', () => {
  const objectPool = new Set(OBJECT_TYPES);
  const relPool = new Set(RELATION_NAMES);
  for (const model of SAMPLE) {
    assert(model.schema_version === '1.1');
    const objects = objectTypeDefs(model);
    assert(objects.length >= 1 && objects.length <= 4, `object-type count ${objects.length}`);
    for (const def of objects) {
      assert(objectPool.has(def.type), `unexpected type ${def.type}`);
      const rels = Object.keys(def.relations ?? {});
      assert(rels.length >= 1 && rels.length <= 3, `relation count ${rels.length} on ${def.type}`);
      for (const r of rels) assert(relPool.has(r), `unexpected relation ${r}`);
    }
  }
});

// --- (2) grammar coverage ----------------------------------------------------------------------------

test('§9.10 grammar COVERAGE: the sample reaches every interesting region', () => {
  const seen = {
    multiType: 0,
    arrow: 0,
    union: 0,
    intersection: 0,
    difference: 0,
    nested: 0,
    usersetRestriction: 0,
    wildcardRestriction: 0,
    computedCycle: 0,
  };
  for (const model of SAMPLE) {
    const objects = objectTypeDefs(model);
    if (objects.length >= 2) seen.multiType++;
    if (objects.some((d) => hasComputedCycle(d))) seen.computedCycle++;
    for (const def of objects) {
      for (const rewrite of Object.values(def.relations ?? {})) {
        if (hasArrow(rewrite)) seen.arrow++;
        if (hasOp(rewrite, 'union')) seen.union++;
        if (hasOp(rewrite, 'intersection')) seen.intersection++;
        if (hasOp(rewrite, 'difference')) seen.difference++;
        if (hasNesting(rewrite)) seen.nested++;
      }
      for (const meta of Object.values(def.metadata?.relations ?? {})) {
        for (const r of meta.directly_related_user_types ?? []) {
          if (r.relation !== undefined) seen.usersetRestriction++;
          if (r.wildcard !== undefined) seen.wildcardRestriction++;
        }
      }
    }
  }
  for (const [feature, count] of Object.entries(seen)) {
    assert(count > 0, `grammar never produced "${feature}" in ${SAMPLE.length} samples`);
  }
});
