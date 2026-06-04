// fast-check arbitraries for the generated stream (CHECKLIST §2.3). Produces VALID C1–C8 models by
// construction: relations are defined in order and only ever reference EARLIER relations, so the
// rewrite graph is acyclic and dangling-free; the assignable/computed split (matrix §1) is respected.
// Focuses the fuzzing on the rewrite operators (C2/C5/C6/C7/C8 + nesting), where resolution bugs
// concentrate; all subjects are plain `user:*` to keep scenarios tractable. C4/C3 are covered by the
// imported + curated streams.

import fc from 'fast-check';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@/ir/openfga-model.ts';
import type { Tuple } from '@/ir/types.ts';

export type Op = 'direct' | 'computed' | 'union' | 'intersection' | 'exclusion';
const OPS: readonly Op[] = ['direct', 'computed', 'union', 'intersection', 'exclusion'];

export interface BuiltModel {
  readonly model: OpenFgaJsonModel;
  readonly assignable: readonly string[]; // relations that accept tuples (have `this`)
  readonly all: readonly string[];
}

/** Deterministically build a valid C1–C8 model from a sequence of ops (acyclic by construction). */
export function buildModel(ops: readonly Op[]): BuiltModel {
  const relations: Record<string, OpenFgaUserset> = {};
  const meta: Record<string, { directly_related_user_types: readonly { type: string }[] }> = {};
  const all: string[] = [];
  const assignable: string[] = [];
  const computed = (j: number): OpenFgaUserset => ({ computedUserset: { relation: `r${j}` } });

  ops.forEach((op, i) => {
    const name = `r${i}`;
    let userset: OpenFgaUserset;
    let isAssignable = false;
    if (op === 'computed' && i >= 1) {
      userset = computed(i - 1);
    } else if (op === 'union' && i >= 1) {
      userset = { union: { child: [{ this: {} }, computed(i - 1)] } };
      isAssignable = true;
    } else if (op === 'intersection' && i >= 2) {
      userset = { intersection: { child: [computed(i - 1), computed(i - 2)] } };
    } else if (op === 'exclusion' && i >= 2) {
      userset = { difference: { base: computed(i - 1), subtract: computed(i - 2) } };
    } else {
      userset = { this: {} }; // direct (and the fallback when there aren't enough earlier relations)
      isAssignable = true;
    }
    relations[name] = userset;
    if (isAssignable) {
      meta[name] = { directly_related_user_types: [{ type: 'user' }] };
      assignable.push(name);
    }
    all.push(name);
  });

  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      { type: 'document', relations, metadata: { relations: meta } },
    ],
  };
  return { model, assignable, all };
}

const USERS: readonly string[] = ['user:u0', 'user:u1', 'user:u2'];

export const arbOps = fc.array(fc.constantFrom(...OPS), { minLength: 1, maxLength: 5 });

export const arbModel: fc.Arbitrary<OpenFgaJsonModel> = arbOps.map((ops) => buildModel(ops).model);

export interface Scenario {
  readonly model: OpenFgaJsonModel;
  readonly tuples: readonly Tuple[];
  readonly checks: readonly { readonly relation: string; readonly user: string }[];
}

/** A full fuzz scenario: a valid model + satisfiable tuples (on assignable relations) + check queries. */
export const arbScenario: fc.Arbitrary<Scenario> = arbOps.chain((ops) => {
  const built = buildModel(ops);
  const arbTuples = fc
    .array(
      fc.record({
        relation: fc.constantFrom(...built.assignable),
        user: fc.constantFrom(...USERS),
      }),
      { maxLength: 8 },
    )
    .map((rows): Tuple[] =>
      rows.map((r) => ({ object: 'document:1', relation: r.relation, user: r.user }))
    );
  const arbChecks = fc.array(
    fc.record({ relation: fc.constantFrom(...built.all), user: fc.constantFrom(...USERS) }),
    { minLength: 1, maxLength: 6 },
  );
  return fc.record({ model: fc.constant(built.model), tuples: arbTuples, checks: arbChecks });
});
