// ListUsers live differential (CHECKLIST §14 Slice B). The offline `ours == reference` agreement is already
// property-tested (1000 seeds, property.test.ts); this adds the CANONICAL leg — OpenFGA's native ListUsers
// endpoint — on a curated set of models (direct · nested group · exclusion · TTU). Reference + ours run every
// commit; OpenFGA joins when ORACLES=1. Scope v1: concrete users of one type — wildcard/userset-filter results
// are out of scope (docs/12), so the curated models avoid wildcards.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { Driver, ListUsersRequest } from '@zanzibar-ts/conformance/driver/types';
import type { OpenFgaJsonModel, Tuple } from '@zanzibar-ts/conformance/ir/types';
import { ReferenceDriver } from '@zanzibar-ts/conformance/driver/reference';
import { OpenFgaDriver } from '@zanzibar-ts/conformance/driver/openfga';
import { oraclesEnabled } from '@zanzibar-ts/conformance/run/oracles-enabled';
import { OursDriver } from '#driver/ours.ts';

interface Scenario {
  readonly label: string;
  readonly model: OpenFgaJsonModel;
  readonly tuples: readonly Tuple[];
  readonly queries: readonly (ListUsersRequest & { readonly expect: readonly string[] })[];
}

const t = (object: string, relation: string, user: string): Tuple => ({ object, relation, user });
const userTypes = (...types: { type: string; relation?: string }[]) => ({
  directly_related_user_types: types,
});

const SCENARIOS: readonly Scenario[] = [
  {
    label: 'direct',
    model: {
      schema_version: '1.1',
      type_definitions: [
        { type: 'user' },
        {
          type: 'document',
          relations: { viewer: { this: {} } },
          metadata: { relations: { viewer: userTypes({ type: 'user' }) } },
        },
      ],
    },
    tuples: [t('document:1', 'viewer', 'user:anne'), t('document:1', 'viewer', 'user:bob')],
    queries: [
      {
        object: 'document:1',
        relation: 'viewer',
        userType: 'user',
        expect: ['user:anne', 'user:bob'],
      },
    ],
  },
  {
    label: 'nested group',
    model: {
      schema_version: '1.1',
      type_definitions: [
        { type: 'user' },
        {
          type: 'group',
          relations: { member: { this: {} } },
          metadata: {
            relations: {
              member: userTypes({ type: 'user' }, { type: 'group', relation: 'member' }),
            },
          },
        },
        {
          type: 'document',
          relations: { viewer: { this: {} } },
          metadata: {
            relations: {
              viewer: userTypes({ type: 'user' }, { type: 'group', relation: 'member' }),
            },
          },
        },
      ],
    },
    tuples: [
      t('group:eng', 'member', 'user:anne'),
      t('group:eng', 'member', 'group:lead#member'),
      t('group:lead', 'member', 'user:carol'),
      t('document:1', 'viewer', 'group:eng#member'),
      t('document:1', 'viewer', 'user:dave'),
    ],
    queries: [
      {
        object: 'document:1',
        relation: 'viewer',
        userType: 'user',
        expect: ['user:anne', 'user:carol', 'user:dave'], // anne direct, carol nested, dave direct
      },
    ],
  },
  {
    label: 'exclusion',
    model: {
      schema_version: '1.1',
      type_definitions: [
        { type: 'user' },
        {
          type: 'document',
          relations: {
            banned: { this: {} },
            viewer: {
              difference: {
                base: { this: {} },
                subtract: { computedUserset: { relation: 'banned' } },
              },
            },
          },
          metadata: {
            relations: { banned: userTypes({ type: 'user' }), viewer: userTypes({ type: 'user' }) },
          },
        },
      ],
    },
    tuples: [
      t('document:1', 'viewer', 'user:anne'),
      t('document:1', 'viewer', 'user:bob'),
      t('document:1', 'banned', 'user:bob'),
    ],
    queries: [
      {
        object: 'document:1',
        relation: 'viewer',
        userType: 'user',
        expect: ['user:anne'],
      },
    ],
  },
  {
    label: 'ttu (parent folder)',
    model: {
      schema_version: '1.1',
      type_definitions: [
        { type: 'user' },
        {
          type: 'folder',
          relations: { viewer: { this: {} } },
          metadata: { relations: { viewer: userTypes({ type: 'user' }) } },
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
              parent: userTypes({ type: 'folder' }),
              viewer: userTypes({ type: 'user' }),
            },
          },
        },
      ],
    },
    tuples: [
      t('folder:f1', 'viewer', 'user:anne'),
      t('document:1', 'parent', 'folder:f1'),
      t('document:1', 'viewer', 'user:bob'),
    ],
    queries: [
      {
        object: 'document:1',
        relation: 'viewer',
        userType: 'user',
        expect: ['user:anne', 'user:bob'],
      },
    ],
  },
];

async function runListUsersDifferential(drivers: readonly Driver[]): Promise<void> {
  for (const scenario of SCENARIOS) {
    for (const driver of drivers) {
      await driver.reset();
      await driver.loadModel(scenario.model);
      await driver.writeTuples(scenario.tuples);
    }
    for (const q of scenario.queries) {
      const results: { name: string; value: readonly string[] }[] = [];
      for (const driver of drivers) {
        assert(driver.listUsers !== undefined, `${driver.name} must implement listUsers`);
        const r = await driver.listUsers({
          object: q.object,
          relation: q.relation,
          userType: q.userType,
        });
        assert(
          r.ok,
          `${driver.name} errored on listUsers ${scenario.label} ${q.object}#${q.relation}`,
        );
        results.push({ name: driver.name, value: [...r.value] });
      }
      const where = `${scenario.label}: listUsers(${q.object}#${q.relation}, ${q.userType})`;
      // every driver agrees with the hand-known expectation (and therefore with each other).
      for (const { name, value } of results) {
        assertEquals(value, [...q.expect], `${name} — ${where}`);
      }
    }
    for (const driver of drivers) await driver.reset();
  }
}

test('listUsers differential [reference, ours] (offline, curated)', async () => {
  await runListUsersDifferential([new ReferenceDriver(), new OursDriver()]);
});

if (oraclesEnabled()) {
  test('listUsers differential [reference, openfga, ours] (live)', async () => {
    await runListUsersDifferential([new ReferenceDriver(), new OpenFgaDriver(), new OursDriver()]);
  });
}
