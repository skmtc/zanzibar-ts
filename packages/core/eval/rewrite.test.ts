// Rewrite operators in isolation (CHECKLIST §3.4). Each op is exercised as a single relation's
// rewrite over a minimal model so its truth table is asserted directly. TTU is Phase 4.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { createEngine, type TupleInput } from '#engine.ts';

const THIS: OpenFgaUserset = { this: {} };
const computed = (relation: string): OpenFgaUserset => ({ computedUserset: { relation } });

/** A `document` type with the given direct relations (all `[user]`) plus one derived relation. */
function model(
  direct: readonly string[],
  derived: string,
  rewrite: OpenFgaUserset,
): OpenFgaJsonModel {
  const relations: Record<string, OpenFgaUserset> = { [derived]: rewrite };
  const meta: Record<string, { directly_related_user_types: readonly { type: string }[] }> = {};
  for (const name of direct) {
    relations[name] = THIS;
    meta[name] = { directly_related_user_types: [{ type: 'user' }] };
  }
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'document',
        relations,
        metadata: { relations: meta },
      },
    ],
  };
}

async function checkOn(
  json: OpenFgaJsonModel,
  tuples: readonly TupleInput[],
  relation: string,
  subject: string,
): Promise<boolean> {
  const built = buildModel(json);
  assert(built.ok, built.ok ? '' : built.error.message);
  const engine = createEngine(built.value);
  await engine.write(tuples);
  const r = await engine.check({ object: 'document:1', relation, subject });
  assert(r.ok);
  return r.value;
}

const t = (relation: string, subject: string): TupleInput => ({
  object: 'document:1',
  relation,
  subject,
});

test('this: resolves only directly-assigned tuples', async () => {
  const m = model(['viewer'], 'noop', computed('viewer'));
  assertEquals(await checkOn(m, [t('viewer', 'user:anne')], 'viewer', 'user:anne'), true);
  assertEquals(await checkOn(m, [], 'viewer', 'user:anne'), false);
});

test('computedUserset: follows another relation on the same object', async () => {
  const m = model(['viewer'], 'can_read', computed('viewer'));
  assertEquals(await checkOn(m, [t('viewer', 'user:anne')], 'can_read', 'user:anne'), true);
  assertEquals(await checkOn(m, [], 'can_read', 'user:anne'), false);
});

test('union: true iff any child true', async () => {
  const m = model(['a', 'b'], 'u', { union: { child: [computed('a'), computed('b')] } });
  assertEquals(await checkOn(m, [t('a', 'user:x')], 'u', 'user:x'), true); // a only
  assertEquals(await checkOn(m, [t('b', 'user:x')], 'u', 'user:x'), true); // b only
  assertEquals(await checkOn(m, [], 'u', 'user:x'), false); // neither
});

test('intersection: true iff all children true', async () => {
  const m = model(['a', 'b'], 'i', { intersection: { child: [computed('a'), computed('b')] } });
  assertEquals(await checkOn(m, [t('a', 'user:x'), t('b', 'user:x')], 'i', 'user:x'), true); // both
  assertEquals(await checkOn(m, [t('a', 'user:x')], 'i', 'user:x'), false); // one
  assertEquals(await checkOn(m, [], 'i', 'user:x'), false); // none
});

test('exclusion: base AND NOT subtract (truth table)', async () => {
  const m = model(['base', 'sub'], 'e', {
    difference: { base: computed('base'), subtract: computed('sub') },
  });
  assertEquals(await checkOn(m, [t('base', 'user:x')], 'e', 'user:x'), true); // base, !sub
  assertEquals(await checkOn(m, [t('base', 'user:x'), t('sub', 'user:x')], 'e', 'user:x'), false); // base, sub
  assertEquals(await checkOn(m, [t('sub', 'user:x')], 'e', 'user:x'), false); // !base, sub
  assertEquals(await checkOn(m, [], 'e', 'user:x'), false); // !base, !sub
});
