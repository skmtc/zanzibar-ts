import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel } from '#ir/openfga-model.ts';
import { SpiceDbDriver } from '#driver/spicedb.ts';
import { runCoreContract } from '#driver/contract.ts';
import { commonCoreFixtures } from '#fixtures/common-core.ts';
import { oraclesEnabled } from '#run/oracles-enabled.ts';
import { assignedName, spiceRel, spiceType } from '#translate/ofga-to-spicedb.ts';

// Gated: registered only with ORACLES=1 against live SpiceDB. Expand is `flattened` (matrix §5), so
// the structural-expand contract is NOT run for SpiceDB — it is corroborated on check + listObjects.
if (oraclesEnabled()) {
  runCoreContract('spicedb', () => new SpiceDbDriver());

  const SPICEDB_URL = 'http://localhost:8443';
  const AUTH = { 'content-type': 'application/json', authorization: 'Bearer zts-dev-key' };

  const prop = (value: unknown, key: string): unknown =>
    typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;

  /** Read back relationships for the mangled `t_document#<relation>` directly (where a write landed). */
  const readSubjects = async (relation: string): Promise<string[]> => {
    const res = await fetch(`${SPICEDB_URL}/v1/relationships/read`, {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({
        consistency: { fullyConsistent: true },
        relationshipFilter: { resourceType: spiceType('document'), optionalRelation: relation },
      }),
    });
    const text = await res.text();
    const ids: string[] = [];
    for (const line of text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)) {
      const parsed: unknown = JSON.parse(line);
      const id = prop(
        prop(prop(prop(prop(parsed, 'result'), 'relationship'), 'subject'), 'object'),
        'objectId',
      );
      if (typeof id === 'string') ids.push(id);
    }
    return ids.sort();
  };

  const modelOf = (tag: string): OpenFgaJsonModel => {
    const f = commonCoreFixtures.find((x) => x.tag === tag);
    const stage = f?.case.stages[0];
    if (stage === undefined || !('json' in stage.model)) throw new Error(`no model ${tag}`);
    return stage.model.json;
  };

  test('spicedb: a write to a blended relation is remapped to <name>_assigned (read-back)', async () => {
    const driver = new SpiceDbDriver();
    await driver.reset();
    await driver.loadModel(modelOf('C6')); // viewer = [user] or editor ⇒ blended
    await driver.writeTuples([{ object: 'document:1', relation: 'viewer', user: 'user:anne' }]);
    // The tuple lands on r_viewer_assigned, NOT on r_viewer (a permission has no stored relationships).
    assertEquals(await readSubjects(assignedName('viewer')), ['anne']);
    assertEquals(await readSubjects(spiceRel('viewer')), []);
    await driver.reset();
  });

  test('spicedb: C6 blended check truth table (direct grant, computed grant, neither)', async () => {
    const driver = new SpiceDbDriver();
    await driver.reset();
    await driver.loadModel(modelOf('C6'));
    await driver.writeTuples([
      { object: 'document:1', relation: 'editor', user: 'user:bob' }, // computed branch
      { object: 'document:1', relation: 'viewer', user: 'user:anne' }, // direct branch (→ viewer_assigned)
    ]);
    const anne = await driver.check({
      object: 'document:1',
      relation: 'viewer',
      user: 'user:anne',
    });
    const bob = await driver.check({ object: 'document:1', relation: 'viewer', user: 'user:bob' });
    const carol = await driver.check({
      object: 'document:1',
      relation: 'viewer',
      user: 'user:carol',
    });
    assert(anne.ok && anne.value === true); // direct
    assert(bob.ok && bob.value === true); // via editor
    assert(carol.ok && carol.value === false); // neither
    await driver.reset();
  });
}

// Offline fast lane: register an explicit skip so the file is not empty (vitest rejects
// test files that register nothing; Deno reported these as ignored).
if (!oraclesEnabled()) {
  test.skip('requires live oracles (ORACLES=1)', () => {});
}
