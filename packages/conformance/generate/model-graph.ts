// §9.10 — grammar-based arbitrary model-graph generator (docs/08 §4.4, blind spot B5). The §2.3/§8.7
// generators each fuzz ONE narrow shape: a single `document` type with `r0..r4` (arbScenario), a fixed
// `document → folder` arrow (arbTtuScenario), or a fixed rich schema with only tuples varying
// (arbRichScenario). This one generates arbitrary OpenFGA TYPE GRAPHS — multiple object types, relations
// whose rewrites nest the full operator set (union / intersection / difference) to a random depth,
// computed-userset references (cycles included), arrow chains across types, and userset / wildcard
// type-restrictions. It is the input to the §9.11 model-ACCEPTANCE differential and the §9.12 SMT search.
// Honest-oracle: no `@zanzibar-ts/core` import (lives in conformance).
//
// "Valid" here means STRUCTURALLY COHERENT, not "semantically accepted":
//   • every type-restriction names a DECLARED type (and, for usersets, a declared relation on it);
//   • every computedUserset / tupleset names a relation DECLARED on the owner type;
//   • the assignable ⇔ `this` invariant holds (directly_related_user_types iff the rewrite admits tuples).
// What it deliberately leaves UNDECIDED — because acceptance is a per-engine call (§9.11) — is whether a
// computed-userset graph LOOPS (OpenFGA's conservative "potential loop" rejection; ours accepts + resolves
// soundly post-§9.3a) and whether an arrow's target relation actually exists on the followed type. References
// are biased to resolve so most graphs are genuine acceptance candidates, not trivially-rejected garbage.

import fc from 'fast-check';
import { match, P } from 'ts-pattern';
import type {
  OpenFgaJsonModel,
  OpenFgaRelationMetadata,
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '#ir/openfga-model.ts';

/** Object (non-terminal) type names the grammar may declare. `user` is always added as the terminal. */
export const OBJECT_TYPES: readonly string[] = ['group', 'folder', 'document', 'resource'];
/** Relation-name pool. A small fixed alphabet keeps references easy to draw and fast-check shrinking tight. */
export const RELATION_NAMES: readonly string[] = [
  'admin',
  'member',
  'parent',
  'owner',
  'editor',
  'viewer',
  'banned',
];

/** Does a rewrite tree contain `this` anywhere? Both ours and OpenFGA enforce assignable ⇔ `this`, so the
 * generator declares directly_related_user_types for a relation iff its rewrite admits direct tuples. */
export function containsThis(node: OpenFgaUserset): boolean {
  return match(node)
    .with({ this: P._ }, () => true)
    .with({ computedUserset: P._ }, () => false)
    .with({ tupleToUserset: P._ }, () => false)
    .with({ union: P.select() }, (u) => u.child.some(containsThis))
    .with({ intersection: P.select() }, (i) => i.child.some(containsThis))
    .with({ difference: P.select() }, (d) => containsThis(d.base) || containsThis(d.subtract))
    .exhaustive();
}

/** A bounded-depth rewrite expression over the owner type's relations. `selfRels` feeds computedUserset and
 * the arrow's tupleset (both must name an owner relation); `arrowRels` feeds the arrow's target relation,
 * which is left unconstrained on purpose — it may or may not exist on the followed type (§9.11 straddle). */
function arbRewrite(
  selfRels: readonly string[],
  arrowRels: readonly string[],
  depth: number,
): fc.Arbitrary<OpenFgaUserset> {
  const leaf: fc.Arbitrary<OpenFgaUserset> = fc.oneof(
    fc.constant<OpenFgaUserset>({ this: {} }),
    fc.constantFrom(...selfRels).map((r): OpenFgaUserset => ({ computedUserset: { relation: r } })),
    fc.record({ ts: fc.constantFrom(...selfRels), cr: fc.constantFrom(...arrowRels) }).map(
      ({ ts, cr }): OpenFgaUserset => ({
        tupleToUserset: { tupleset: { relation: ts }, computedUserset: { relation: cr } },
      }),
    ),
  );
  if (depth <= 0) return leaf;
  const sub = arbRewrite(selfRels, arrowRels, depth - 1);
  return fc.oneof(
    { arbitrary: leaf, weight: 3 },
    {
      arbitrary: fc.array(sub, { minLength: 2, maxLength: 3 }).map(
        (child): OpenFgaUserset => ({
          union: { child },
        }),
      ),
      weight: 2,
    },
    {
      arbitrary: fc.array(sub, { minLength: 2, maxLength: 3 }).map(
        (child): OpenFgaUserset => ({
          intersection: { child },
        }),
      ),
      weight: 1,
    },
    {
      arbitrary: fc.record({ base: sub, subtract: sub }).map(
        (difference): OpenFgaUserset => ({
          difference,
        }),
      ),
      weight: 1,
    },
  );
}

/** A directly_related_user_types entry: a plain type, a public wildcard, a whole-object type, or a userset
 * (a declared relation on a declared type — biased to resolve, so dangling restrictions stay rare). */
function arbRestriction(
  relsByType: Readonly<Record<string, readonly string[]>>,
): fc.Arbitrary<OpenFgaRelationReference> {
  const objectTypes = Object.keys(relsByType);
  const usersetTargets = objectTypes.flatMap((t) =>
    relsByType[t]!.map((relation) => ({ type: t, relation })),
  );
  const options: fc.Arbitrary<OpenFgaRelationReference>[] = [
    fc.constant<OpenFgaRelationReference>({ type: 'user' }),
    fc.constant<OpenFgaRelationReference>({ type: 'user', wildcard: {} }),
    fc.constantFrom(...objectTypes).map((type): OpenFgaRelationReference => ({ type })),
  ];
  if (usersetTargets.length > 0) {
    options.push(
      fc.constantFrom(...usersetTargets).map(
        ({ type, relation }): OpenFgaRelationReference => ({
          type,
          relation,
        }),
      ),
    );
  }
  return fc.oneof(...options);
}

interface RelSpec {
  readonly rewrite: OpenFgaUserset;
  readonly restrictions: readonly OpenFgaRelationReference[];
}

/** A rewrite plus its restrictions, kept consistent with the assignable ⇔ `this` invariant. */
function arbRelSpec(
  selfRels: readonly string[],
  relsByType: Readonly<Record<string, readonly string[]>>,
): fc.Arbitrary<RelSpec> {
  return arbRewrite(selfRels, RELATION_NAMES, 2).chain((rewrite) =>
    containsThis(rewrite)
      ? fc
          .array(arbRestriction(relsByType), { minLength: 1, maxLength: 3 })
          .map((restrictions): RelSpec => ({ rewrite, restrictions }))
      : fc.constant<RelSpec>({ rewrite, restrictions: [] }),
  );
}

interface NamedRel {
  readonly name: string;
  readonly spec: RelSpec;
}

function assembleModel(byType: ReadonlyMap<string, readonly NamedRel[]>): OpenFgaJsonModel {
  const typeDefinitions: OpenFgaTypeDefinition[] = [{ type: 'user' }];
  for (const [type, rels] of byType) {
    const relations: Record<string, OpenFgaUserset> = {};
    const metaRelations: Record<string, OpenFgaRelationMetadata> = {};
    for (const { name, spec } of rels) {
      relations[name] = spec.rewrite;
      if (spec.restrictions.length > 0) {
        metaRelations[name] = { directly_related_user_types: spec.restrictions };
      }
    }
    typeDefinitions.push({ type, relations, metadata: { relations: metaRelations } });
  }
  return { schema_version: '1.1', type_definitions: typeDefinitions };
}

/** The grammar-based arbitrary OpenFGA model. 1–4 object types (+ terminal `user`), each with 1–3 relations
 * whose rewrites nest to depth 2 over the full operator set; references resolve within the declared name
 * universe (§9.11 acceptance is then decided per-engine on loops + arrow targets). */
export const arbModelGraph: fc.Arbitrary<OpenFgaJsonModel> = fc
  .uniqueArray(fc.constantFrom(...OBJECT_TYPES), { minLength: 1, maxLength: 4 })
  .chain((types) =>
    fc
      .tuple(
        ...types.map(() =>
          fc.uniqueArray(fc.constantFrom(...RELATION_NAMES), { minLength: 1, maxLength: 3 }),
        ),
      )
      .map((relLists) => types.map((type, i) => ({ type, rels: relLists[i]! }))),
  )
  .chain((typeRels) => {
    const relsByType: Record<string, readonly string[]> = {};
    for (const { type, rels } of typeRels) relsByType[type] = rels;
    const flat = typeRels.flatMap(({ type, rels }) =>
      rels.map((rel) => ({ type, rel, selfRels: rels })),
    );
    return fc
      .tuple(...flat.map(({ selfRels }) => arbRelSpec(selfRels, relsByType)))
      .map((specs) => {
        const byType = new Map<string, NamedRel[]>();
        flat.forEach((f, i) => {
          const list = byType.get(f.type) ?? [];
          list.push({ name: f.rel, spec: specs[i]! });
          byType.set(f.type, list);
        });
        return assembleModel(byType);
      });
  });

// --- analysis predicates (the two OpenFGA-only rejection classes, §9.11) -------------------------

function computedRefsOf(node: OpenFgaUserset): string[] {
  return match(node)
    .with({ this: P._ }, () => [])
    .with({ computedUserset: P.select() }, (c) => [c.relation])
    .with({ tupleToUserset: P._ }, () => [])
    .with({ union: P.select() }, (u) => u.child.flatMap(computedRefsOf))
    .with({ intersection: P.select() }, (i) => i.child.flatMap(computedRefsOf))
    .with({ difference: P.select() }, (d) => [
      ...computedRefsOf(d.base),
      ...computedRefsOf(d.subtract),
    ])
    .exhaustive();
}

function nodeHasArrow(node: OpenFgaUserset): boolean {
  return match(node)
    .with({ tupleToUserset: P._ }, () => true)
    .with({ union: P.select() }, (u) => u.child.some(nodeHasArrow))
    .with({ intersection: P.select() }, (i) => i.child.some(nodeHasArrow))
    .with({ difference: P.select() }, (d) => nodeHasArrow(d.base) || nodeHasArrow(d.subtract))
    .otherwise(() => false);
}

/** Does any relation reach an arrow? OpenFGA validates the arrow's target relation against the followed
 * type(s); ours does not (§9.11 leniency class), so an arrow is one reason OpenFGA may reject what ours
 * accepts. */
export function hasArrowAnywhere(model: OpenFgaJsonModel): boolean {
  return model.type_definitions.some((def) =>
    Object.values(def.relations ?? {}).some(nodeHasArrow),
  );
}

/** Does the model's static dependency graph loop? Edges follow computed-userset rewrites (same type) AND
 * userset type-restrictions (`directly_related_user_types` with a `relation`, cross type) — exactly the two
 * edge kinds OpenFGA's "potential loop" check traverses. A cycle here is OpenFGA's dominant rejection class
 * for coherent models (ours has no such static check — it accepts and resolves soundly, cut cycle → false,
 * §9.3a). NOTE: this is a SUPERSET of OpenFGA's actual rejections — legal recursions like the nested-group
 * `member: [user, group#member]` also form a cycle here yet OpenFGA ACCEPTS them. That over-coverage is by
 * design: §9.11 only uses this to EXPLAIN rejections (`rejected ⟹ cycle ∨ arrow`), never to predict them. */
export function hasDependencyCycleAnywhere(model: OpenFgaJsonModel): boolean {
  const edges = new Map<string, string[]>();
  for (const def of model.type_definitions) {
    for (const [name, rewrite] of Object.entries(def.relations ?? {})) {
      const outs = computedRefsOf(rewrite).map((c) => `${def.type}#${c}`);
      for (const r of def.metadata?.relations?.[name]?.directly_related_user_types ?? []) {
        if (r.relation !== undefined) outs.push(`${r.type}#${r.relation}`);
      }
      edges.set(`${def.type}#${name}`, outs);
    }
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const walk = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (done.has(id)) return false;
    visiting.add(id);
    for (const next of edges.get(id) ?? []) {
      if (edges.has(next) && walk(next)) return true;
    }
    visiting.delete(id);
    done.add(id);
    return false;
  };
  return [...edges.keys()].some(walk);
}

// --- defect injection (§9.11 teeth) --------------------------------------------------------------
// `arbModelGraph` is coherent BY CONSTRUCTION, so ours (whose model validation is a subset of OpenFGA's)
// accepts every one — making `openfga-accepts ⟹ ours-accepts` vacuous on it. The teeth live in its
// contrapositive, `ours-rejects ⟹ openfga-rejects`: take a coherent model and inject ONE defect that ours
// rejects, then assert OpenFGA rejects it too (if it doesn't, ours OVER-REJECTS a valid canonical model).
// Each defect isolates exactly one of `core/model/build.ts`'s rejection rules.

export const DEFECTS = [
  'dangling-computed',
  'dangling-tupleset',
  'dangling-type-restriction',
  'dangling-userset-restriction',
  'this-without-assignable',
  'assignable-without-this',
  'duplicate-type',
] as const;
export type Defect = (typeof DEFECTS)[number];
export interface DefectiveModel {
  readonly model: OpenFgaJsonModel;
  readonly defect: Defect;
}

/** Rebuild `model` with one relation's rewrite + restrictions replaced (restrictions `[]` ⇒ drop metadata). */
function replaceRelation(
  model: OpenFgaJsonModel,
  typeName: string,
  relName: string,
  rewrite: OpenFgaUserset,
  restrictions: readonly OpenFgaRelationReference[],
): OpenFgaJsonModel {
  const typeDefinitions = model.type_definitions.map((def) => {
    if (def.type !== typeName) return def;
    const relations = { ...def.relations, [relName]: rewrite };
    const metaRelations = { ...def.metadata?.relations };
    if (restrictions.length > 0) {
      metaRelations[relName] = { directly_related_user_types: restrictions };
    } else {
      delete metaRelations[relName];
    }
    return { type: def.type, relations, metadata: { relations: metaRelations } };
  });
  return { schema_version: '1.1', type_definitions: typeDefinitions };
}

function applyDefect(
  model: OpenFgaJsonModel,
  defect: Defect,
  target: { type: string; rel: string },
  anyObjectType: string,
): OpenFgaJsonModel {
  const { type, rel } = target;
  const ownerRels = Object.keys(
    model.type_definitions.find((t) => t.type === type)?.relations ?? {},
  );
  const otherRel = ownerRels.find((r) => r !== rel) ?? rel; // a real computed target (avoids a 2nd defect)
  return match(defect)
    .with('dangling-computed', () =>
      replaceRelation(model, type, rel, { computedUserset: { relation: 'ghost' } }, []),
    )
    .with('dangling-tupleset', () =>
      replaceRelation(
        model,
        type,
        rel,
        {
          tupleToUserset: {
            tupleset: { relation: 'ghost' },
            computedUserset: { relation: 'viewer' },
          },
        },
        [],
      ),
    )
    .with('dangling-type-restriction', () =>
      replaceRelation(model, type, rel, { this: {} }, [{ type: 'ghosttype' }]),
    )
    .with('dangling-userset-restriction', () =>
      replaceRelation(model, type, rel, { this: {} }, [
        {
          type: anyObjectType,
          relation: 'ghost',
        },
      ]),
    )
    .with('this-without-assignable', () => replaceRelation(model, type, rel, { this: {} }, []))
    .with('assignable-without-this', () =>
      replaceRelation(model, type, rel, { computedUserset: { relation: otherRel } }, [
        {
          type: 'user',
        },
      ]),
    )
    .with('duplicate-type', () => ({
      schema_version: '1.1' as const,
      type_definitions: [
        ...model.type_definitions,
        { type: anyObjectType, relations: {}, metadata: { relations: {} } },
      ],
    }))
    .exhaustive();
}

/** A coherent model with exactly one injected, ours-rejected defect (labelled). */
export const arbDefectiveModel: fc.Arbitrary<DefectiveModel> = arbModelGraph.chain((model) => {
  const objectDefs = model.type_definitions.filter((t) => t.type !== 'user');
  const anyObjectType = objectDefs[0]!.type;
  const targets = objectDefs.flatMap((t) =>
    Object.keys(t.relations ?? {}).map((rel) => ({ type: t.type, rel })),
  );
  return fc
    .record({
      defect: fc.constantFrom(...DEFECTS),
      target: fc.constantFrom(...targets),
    })
    .map(
      ({ defect, target }): DefectiveModel => ({
        model: applyDefect(model, defect, target, anyObjectType),
        defect,
      }),
    );
});
