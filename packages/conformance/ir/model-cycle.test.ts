import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel } from '#ir/openfga-model.ts';
import { commonCoreFixtures } from '#fixtures/common-core.ts';
import { ttuFixtures } from '#fixtures/ttu.ts';
import { hasSchemaCycle } from '#ir/model-cycle.ts';

const all = [...commonCoreFixtures, ...ttuFixtures];
const modelOf = (tag: string): OpenFgaJsonModel => {
  const stage = all.find((f) => f.tag === tag)?.case.stages[0];
  if (stage === undefined || !('json' in stage.model)) throw new Error(tag);
  return stage.model.json;
};

test('cycle through a computed-userset + userset type-restriction is detected', () => {
  // editor: [user, document#viewer]; viewer = editor ⇒ editor → viewer → editor.
  const model: OpenFgaJsonModel = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations: { editor: { this: {} }, viewer: { computedUserset: { relation: 'editor' } } },
        metadata: {
          relations: {
            editor: {
              directly_related_user_types: [
                { type: 'user' },
                {
                  type: 'document',
                  relation: 'viewer',
                },
              ],
            },
          },
        },
      },
    ],
  };
  assert(hasSchemaCycle(model));
});

test('no false positive: C1–C8 common core is acyclic', () => {
  for (const { tag } of commonCoreFixtures) assert(!hasSchemaCycle(modelOf(tag)), tag);
});

test('no false positive: legal TTU arrow recursion (C9/C10) is NOT a cycle', () => {
  assert(!hasSchemaCycle(modelOf('C9')));
  assert(!hasSchemaCycle(modelOf('C10')));
  assert(!hasSchemaCycle(modelOf('C11')));
});
