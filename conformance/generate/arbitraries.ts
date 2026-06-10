// fast-check arbitraries for the generated stream (CHECKLIST §2.3). Produces VALID C1–C8 models by
// construction: relations are defined in order and only ever reference EARLIER relations, so the
// rewrite graph is acyclic and dangling-free; the assignable/computed split (matrix §1) is respected.
// Focuses the fuzzing on the rewrite operators (C2/C5/C6/C7/C8 + nesting), where resolution bugs
// concentrate; all subjects are plain `user:*` to keep scenarios tractable. C4/C3 are covered by the
// imported + curated streams.

import fc from 'fast-check';
import type { OpenFgaJsonModel, OpenFgaUserset } from '#ir/openfga-model.ts';
import type { Tuple } from '#ir/types.ts';

export type Op = 'direct' | 'computed' | 'union' | 'intersection' | 'exclusion';
export const OPS: readonly Op[] = ['direct', 'computed', 'union', 'intersection', 'exclusion'];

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

export const USERS: readonly string[] = ['user:u0', 'user:u1', 'user:u2'];

export const arbOps: fc.Arbitrary<Op[]> = fc.array(fc.constantFrom(...OPS), {
  minLength: 1,
  maxLength: 5,
});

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
      rows.map((r) => ({ object: 'document:1', relation: r.relation, user: r.user })),
    );
  const arbChecks = fc.array(
    fc.record({ relation: fc.constantFrom(...built.all), user: fc.constantFrom(...USERS) }),
    { minLength: 1, maxLength: 6 },
  );
  return fc.record({ model: fc.constant(built.model), tuples: arbTuples, checks: arbChecks });
});

// --- TTU (C9–C11, Phase 4) ---------------------------------------------------------------------
// A fixed `document → folder` arrow model; only tuples + queries vary. `document.viewer` is the C10
// blend (`[user] or viewer from parent`), so both the direct branch and the arrow branch are fuzzed,
// and documents may have multiple parents (the arrow's "any parent grants" OR). Single-level on
// purpose — no folder→folder parent — so no data cycles arise to confuse the fuzz comparison.

export const TTU_MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'folder',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        viewer: {
          union: {
            child: [
              { this: {} },
              {
                tupleToUserset: {
                  tupleset: { relation: 'parent' },
                  computedUserset: { relation: 'viewer' },
                },
              },
            ],
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'folder' }] },
          viewer: { directly_related_user_types: [{ type: 'user' }] },
        },
      },
    },
  ],
};

export const FOLDERS: readonly string[] = ['folder:f0', 'folder:f1', 'folder:f2'];
export const DOCS: readonly string[] = ['document:d0', 'document:d1', 'document:d2'];

export interface TtuScenario {
  readonly model: OpenFgaJsonModel;
  readonly tuples: readonly Tuple[];
  readonly checks: readonly {
    readonly object: string;
    readonly relation: string;
    readonly user: string;
  }[];
  readonly listObjects: readonly { readonly user: string }[];
}

export const arbTtuScenario: fc.Arbitrary<TtuScenario> = fc
  .record({
    folderViewers: fc.array(
      fc.record({ folder: fc.constantFrom(...FOLDERS), user: fc.constantFrom(...USERS) }),
      { maxLength: 6 },
    ),
    docParents: fc.array(
      fc.record({ doc: fc.constantFrom(...DOCS), folder: fc.constantFrom(...FOLDERS) }),
      { maxLength: 6 },
    ),
    docDirect: fc.array(
      fc.record({ doc: fc.constantFrom(...DOCS), user: fc.constantFrom(...USERS) }),
      { maxLength: 6 },
    ),
    checks: fc.array(
      fc.record({ doc: fc.constantFrom(...DOCS), user: fc.constantFrom(...USERS) }),
      { minLength: 1, maxLength: 6 },
    ),
  })
  .map(({ folderViewers, docParents, docDirect, checks }): TtuScenario => {
    const tuples: Tuple[] = [
      ...folderViewers.map((r) => ({ object: r.folder, relation: 'viewer', user: r.user })),
      ...docParents.map((r) => ({ object: r.doc, relation: 'parent', user: r.folder })),
      ...docDirect.map((r) => ({ object: r.doc, relation: 'viewer', user: r.user })),
    ];
    return {
      model: TTU_MODEL,
      tuples,
      checks: checks.map((c) => ({ object: c.doc, relation: 'viewer', user: c.user })),
      listObjects: USERS.map((user) => ({ user })),
    };
  });

// --- rich generator (CHECKLIST §8.7 generator diversity) ---------------------------------------
// The C1–C8 and TTU generators above each fuzz ONE narrow shape. This one fuzzes a single FIXED but
// deliberately rich schema — multiple types, userset subjects, recursion, the arrow, and a deeply
// nested rewrite — varying only tuples + queries. It exercises construct INTERACTIONS the narrow
// generators miss (a banned member of a group that grants editor via a parent folder…), and is the
// seed shape intended to feed the live differential fuzz loop (§8.2).

const RICH_MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: {
        relations: {
          member: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'folder',
      relations: { viewer: { this: {} } },
      metadata: {
        relations: {
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        owner: { this: {} },
        banned: { this: {} },
        editor: { union: { child: [{ this: {} }, { computedUserset: { relation: 'owner' } }] } },
        viewer: {
          difference: {
            base: {
              union: {
                child: [
                  { this: {} },
                  { computedUserset: { relation: 'editor' } },
                  {
                    tupleToUserset: {
                      tupleset: { relation: 'parent' },
                      computedUserset: { relation: 'viewer' },
                    },
                  },
                ],
              },
            },
            subtract: { computedUserset: { relation: 'banned' } },
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'folder' }] },
          owner: { directly_related_user_types: [{ type: 'user' }] },
          banned: { directly_related_user_types: [{ type: 'user' }] },
          editor: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const GROUPS: readonly string[] = ['group:g0', 'group:g1'];

export interface RichScenario {
  readonly model: OpenFgaJsonModel;
  readonly tuples: readonly Tuple[];
  readonly checks: readonly {
    readonly object: string;
    readonly relation: string;
    readonly user: string;
  }[];
  readonly listObjects: readonly {
    readonly type: string;
    readonly relation: string;
    readonly user: string;
  }[];
}

const userOrGroupset = fc.oneof(
  fc.constantFrom(...USERS),
  fc.constantFrom(...GROUPS.map((g) => `${g}#member`)),
);

export const arbRichScenario: fc.Arbitrary<RichScenario> = fc
  .record({
    groupMembers: fc.array(
      fc.record({ group: fc.constantFrom(...GROUPS), member: userOrGroupset }),
      {
        maxLength: 6,
      },
    ),
    folderViewers: fc.array(
      fc.record({ folder: fc.constantFrom(...FOLDERS), user: userOrGroupset }),
      { maxLength: 5 },
    ),
    docParents: fc.array(
      fc.record({ doc: fc.constantFrom(...DOCS), folder: fc.constantFrom(...FOLDERS) }),
      { maxLength: 5 },
    ),
    docOwners: fc.array(
      fc.record({ doc: fc.constantFrom(...DOCS), user: fc.constantFrom(...USERS) }),
      {
        maxLength: 4,
      },
    ),
    docEditors: fc.array(fc.record({ doc: fc.constantFrom(...DOCS), user: userOrGroupset }), {
      maxLength: 4,
    }),
    docBanned: fc.array(
      fc.record({ doc: fc.constantFrom(...DOCS), user: fc.constantFrom(...USERS) }),
      {
        maxLength: 4,
      },
    ),
    docViewers: fc.array(fc.record({ doc: fc.constantFrom(...DOCS), user: userOrGroupset }), {
      maxLength: 4,
    }),
  })
  .map((g): RichScenario => {
    const tuples: Tuple[] = [
      ...g.groupMembers.map((r) => ({ object: r.group, relation: 'member', user: r.member })),
      ...g.folderViewers.map((r) => ({ object: r.folder, relation: 'viewer', user: r.user })),
      ...g.docParents.map((r) => ({ object: r.doc, relation: 'parent', user: r.folder })),
      ...g.docOwners.map((r) => ({ object: r.doc, relation: 'owner', user: r.user })),
      ...g.docEditors.map((r) => ({ object: r.doc, relation: 'editor', user: r.user })),
      ...g.docBanned.map((r) => ({ object: r.doc, relation: 'banned', user: r.user })),
      ...g.docViewers.map((r) => ({ object: r.doc, relation: 'viewer', user: r.user })),
    ];
    const checks = DOCS.flatMap((doc) =>
      USERS.map((user) => ({ object: doc, relation: 'viewer', user })),
    );
    const listObjects = USERS.flatMap((user) => [
      { type: 'document', relation: 'viewer', user },
      { type: 'document', relation: 'editor', user },
      { type: 'folder', relation: 'viewer', user },
    ]);
    return { model: RICH_MODEL, tuples, checks, listObjects };
  });
