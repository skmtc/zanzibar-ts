// Caveats (conditions) live differential (CHECKLIST §15.6). The offline CEL evaluator is already pinned by
// the from-spec truth tables + the cel-js fuzz (§15.4) and the engine wiring by `condition.test.ts` (§15.5);
// this adds the CANONICAL end-to-end leg — OpenFGA (cel-go) — over curated conditioned cases: direct
// condition, write-time baked context (request wins), a condition under a computed hop, ephemeral contextual
// tuples (plain + conditioned), and conditions through listObjects / listUsers. Ours runs every commit
// (vs the hand-known expectation); OpenFGA joins when ORACLES=1, asserting `ours == openfga`.
//
// Reference / SpiceDB / Datalog are FENCED from conditioned cases (no CEL — matrix §4); they simply don't
// participate in this differential.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import { match } from 'ts-pattern';
import type { Driver } from '@zanzibar-ts/conformance/driver/types';
import type { OpenFgaJsonModel, Tuple } from '@zanzibar-ts/conformance/ir/types';
import { OpenFgaDriver } from '@zanzibar-ts/conformance/driver/openfga';
import { oraclesEnabled } from '@zanzibar-ts/conformance/run/oracles-enabled';
import { OursDriver } from '#driver/ours.ts';

type Ctx = Record<string, unknown>;

type Query =
  | {
      readonly kind: 'check';
      readonly object: string;
      readonly relation: string;
      readonly user: string;
      readonly context?: Ctx;
      readonly contextualTuples?: readonly Tuple[];
      readonly expect: 'allow' | 'deny' | 'error';
    }
  | {
      readonly kind: 'listObjects';
      readonly user: string;
      readonly type: string;
      readonly relation: string;
      readonly context?: Ctx;
      readonly expect: readonly string[] | 'error';
    }
  | {
      readonly kind: 'listUsers';
      readonly object: string;
      readonly relation: string;
      readonly userType: string;
      readonly context?: Ctx;
      readonly expect: readonly string[] | 'error';
    };

interface Scenario {
  readonly label: string;
  readonly model: OpenFgaJsonModel;
  readonly tuples: readonly Tuple[];
  readonly queries: readonly Query[];
}

// A `viewer: [user with x_less_than]` model; condition `x < 100`.
const X_LESS_THAN: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: {
        relations: {
          viewer: { directly_related_user_types: [{ type: 'user', condition: 'x_less_than' }] },
        },
      },
    },
  ],
  conditions: {
    x_less_than: {
      name: 'x_less_than',
      expression: 'x < 100',
      parameters: { x: { type_name: 'TYPE_NAME_INT' } },
    },
  },
};

// `editor: [user with x_less_than]`, `viewer: editor` — the condition sits under a computed hop.
const COMPUTED_HOP: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { editor: { this: {} }, viewer: { computedUserset: { relation: 'editor' } } },
      metadata: {
        relations: {
          editor: { directly_related_user_types: [{ type: 'user', condition: 'x_less_than' }] },
        },
      },
    },
  ],
  conditions: {
    x_less_than: {
      name: 'x_less_than',
      expression: 'x < 100',
      parameters: { x: { type_name: 'TYPE_NAME_INT' } },
    },
  },
};

// `parent: [folder with x_less_than]`, `viewer: viewer from parent` — the condition sits on the TUPLESET of
// an arrow, so it is `resolveTtu` that has to evaluate it (§15.5 × C9). Without the gate there, an
// expired/false-conditioned parent link is a permanent unconditional grant.
const TTU_TUPLESET: OpenFgaJsonModel = {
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
          tupleToUserset: {
            tupleset: { relation: 'parent' },
            computedUserset: { relation: 'viewer' },
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'folder', condition: 'x_less_than' }] },
          viewer: { directly_related_user_types: [] },
        },
      },
    },
  ],
  conditions: {
    x_less_than: {
      name: 'x_less_than',
      expression: 'x < 100',
      parameters: { x: { type_name: 'TYPE_NAME_INT' } },
    },
  },
};

// Plain unconditioned `viewer: [user]` — for the ephemeral-contextual-tuple case.
const UNCONDITIONED: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
  ],
};

const SCENARIOS: readonly Scenario[] = [
  {
    label: 'direct condition',
    model: X_LESS_THAN,
    tuples: [
      {
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        condition: { name: 'x_less_than' },
      },
    ],
    queries: [
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        context: { x: 10 },
        expect: 'allow',
      },
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        context: { x: 101 },
        expect: 'deny',
      },
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        expect: 'error',
      }, // missing param
      {
        kind: 'listObjects',
        user: 'user:jon',
        type: 'document',
        relation: 'viewer',
        context: { x: 10 },
        expect: ['document:1'],
      },
      {
        kind: 'listObjects',
        user: 'user:jon',
        type: 'document',
        relation: 'viewer',
        context: { x: 200 },
        expect: [],
      },
      {
        kind: 'listUsers',
        object: 'document:1',
        relation: 'viewer',
        userType: 'user',
        context: { x: 10 },
        expect: ['user:jon'],
      },
      {
        kind: 'listUsers',
        object: 'document:1',
        relation: 'viewer',
        userType: 'user',
        context: { x: 200 },
        expect: [],
      },
    ],
  },
  {
    // OpenFGA semantics (verified live): the tuple's write-time baked context WINS over the request context;
    // the request only fills params the baked context does not freeze.
    label: 'baked context wins; request fills the gaps',
    model: X_LESS_THAN,
    tuples: [
      {
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        condition: { name: 'x_less_than', context: { x: 10 } },
      },
    ],
    queries: [
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        expect: 'allow',
      }, // baked x=10
      // a conflicting request value is ignored — baked x=10 wins → still allow.
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        context: { x: 500 },
        expect: 'allow',
      },
    ],
  },
  {
    label: 'request context fills a param the baked context leaves unset',
    model: X_LESS_THAN,
    tuples: [
      {
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        condition: { name: 'x_less_than', context: {} },
      },
    ],
    queries: [
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        context: { x: 5 },
        expect: 'allow',
      },
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        context: { x: 500 },
        expect: 'deny',
      },
    ],
  },
  {
    label: 'condition under a computed hop',
    model: COMPUTED_HOP,
    tuples: [
      {
        object: 'document:1',
        relation: 'editor',
        user: 'user:amy',
        condition: { name: 'x_less_than' },
      },
    ],
    queries: [
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:amy',
        context: { x: 5 },
        expect: 'allow',
      },
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:amy',
        context: { x: 500 },
        expect: 'deny',
      },
    ],
  },
  {
    label: 'condition on an arrow tupleset',
    model: TTU_TUPLESET,
    tuples: [
      {
        object: 'document:1',
        relation: 'parent',
        user: 'folder:1',
        condition: { name: 'x_less_than' },
      },
      { object: 'folder:1', relation: 'viewer', user: 'user:jon' },
    ],
    queries: [
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        context: { x: 5 },
        expect: 'allow',
      },
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        context: { x: 500 },
        expect: 'deny',
      },
      {
        kind: 'listObjects',
        user: 'user:jon',
        type: 'document',
        relation: 'viewer',
        context: { x: 500 },
        expect: [],
      },
      {
        kind: 'listUsers',
        object: 'document:1',
        relation: 'viewer',
        userType: 'user',
        context: { x: 500 },
        expect: [],
      },
    ],
  },
  {
    label: 'ephemeral contextual tuple (unconditioned)',
    model: UNCONDITIONED,
    tuples: [],
    queries: [
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:jon',
        contextualTuples: [{ object: 'document:1', relation: 'viewer', user: 'user:jon' }],
        expect: 'allow',
      },
      { kind: 'check', object: 'document:1', relation: 'viewer', user: 'user:jon', expect: 'deny' }, // not persisted
    ],
  },
  {
    label: 'conditioned contextual tuple',
    model: X_LESS_THAN,
    tuples: [],
    queries: [
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:amy',
        contextualTuples: [
          {
            object: 'document:1',
            relation: 'viewer',
            user: 'user:amy',
            condition: { name: 'x_less_than' },
          },
        ],
        context: { x: 5 },
        expect: 'allow',
      },
      {
        kind: 'check',
        object: 'document:1',
        relation: 'viewer',
        user: 'user:amy',
        contextualTuples: [
          {
            object: 'document:1',
            relation: 'viewer',
            user: 'user:amy',
            condition: { name: 'x_less_than' },
          },
        ],
        context: { x: 5000 },
        expect: 'deny',
      },
    ],
  },
];

/** A driver query → a normalized comparable outcome string (so `ours == openfga` is a string compare). */
async function runQuery(driver: Driver, q: Query): Promise<string> {
  return await match(q)
    .with({ kind: 'check' }, async (c) => {
      const r = await driver.check({
        object: c.object,
        relation: c.relation,
        user: c.user,
        context: c.context,
        contextualTuples: c.contextualTuples,
      });
      return r.ok ? `check:${r.value}` : `check:error:${r.error}`;
    })
    .with({ kind: 'listObjects' }, async (l) => {
      const r = await driver.listObjects({
        user: l.user,
        type: l.type,
        relation: l.relation,
        context: l.context,
      });
      return r.ok ? `lo:${[...r.value].join(',')}` : `lo:error:${r.error}`;
    })
    .with({ kind: 'listUsers' }, async (l) => {
      assert(driver.listUsers !== undefined, `${driver.name} must implement listUsers`);
      const r = await driver.listUsers({
        object: l.object,
        relation: l.relation,
        userType: l.userType,
        context: l.context,
      });
      return r.ok ? `lu:${[...r.value].join(',')}` : `lu:error:${r.error}`;
    })
    .exhaustive();
}

/** The expected normalized outcome for a query (hand-known; conditions are evaluated from the CEL spec). */
function expectedOutcome(q: Query): string {
  return match(q)
    .with({ kind: 'check' }, (c) =>
      match(c.expect)
        .with('allow', () => 'check:true')
        .with('deny', () => 'check:false')
        .with('error', () => 'check:error:condition_error')
        .exhaustive(),
    )
    .with({ kind: 'listObjects' }, (l) =>
      l.expect === 'error' ? 'lo:error:condition_error' : `lo:${[...l.expect].join(',')}`,
    )
    .with({ kind: 'listUsers' }, (l) =>
      l.expect === 'error' ? 'lu:error:condition_error' : `lu:${[...l.expect].join(',')}`,
    )
    .exhaustive();
}

async function runCaveatsDifferential(drivers: readonly Driver[]): Promise<void> {
  for (const scenario of SCENARIOS) {
    for (const driver of drivers) {
      await driver.reset();
      await driver.loadModel(scenario.model);
      if (scenario.tuples.length > 0) await driver.writeTuples(scenario.tuples);
    }
    for (const q of scenario.queries) {
      const expected = expectedOutcome(q);
      for (const driver of drivers) {
        const got = await runQuery(driver, q);
        assertEquals(got, expected, `${driver.name} — ${scenario.label} — ${JSON.stringify(q)}`);
      }
    }
    for (const driver of drivers) await driver.reset();
  }
}

test('caveats differential [ours] (offline, curated vs hand-known)', async () => {
  await runCaveatsDifferential([new OursDriver()]);
});

if (oraclesEnabled()) {
  test('caveats differential [openfga, ours] (live)', async () => {
    await runCaveatsDifferential([new OpenFgaDriver(), new OursDriver()]);
  });
}
