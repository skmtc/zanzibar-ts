import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import type { TestSuite } from '#ir/types.ts';
import { lowerDsl, lowerSuite } from '#load/loader.ts';
import { validateAndLintSuite } from '#ir/scope-lint.ts';
import { runGolden } from '#run/runner.ts';
import { ReferenceDriver } from '#driver/reference.ts';
import { OPENFGA_URL, oraclesEnabled } from '#run/oracles-enabled.ts';

const C2_DSL = `model
  schema 1.1
type user
type document
  relations
    define viewer: [user]`;

const C6_DSL = `model
  schema 1.1
type user
type document
  relations
    define editor: [user]
    define viewer: [user] or editor`;

const C8_DSL = `model
  schema 1.1
type user
type document
  relations
    define editor: [user]
    define banned: [user]
    define can_edit: editor but not banned`;

// --- offline: lowering produces JSON that validates and resolves (no oracle) --------------------

test('loader lowers DSL → JSON that validates and resolves', async () => {
  const suite: TestSuite = {
    tests: [
      {
        name: 'c2-dsl',
        stages: [
          {
            model: { dsl: C2_DSL },
            tuples: [{ object: 'document:1', relation: 'viewer', user: 'user:anne' }],
            checkAssertions: [
              {
                tuple: { object: 'document:1', relation: 'viewer', user: 'user:anne' },
                expectation: 'true',
              },
              {
                tuple: { object: 'document:2', relation: 'viewer', user: 'user:anne' },
                expectation: 'false',
              },
            ],
          },
        ],
      },
    ],
  };
  const lowered = lowerSuite(suite);
  assertEquals(validateAndLintSuite(lowered).ok, true);
  const report = await runGolden(lowered, new ReferenceDriver());
  assertEquals(report.failures, []);
});

test('loader: malformed DSL surfaces an error', () => {
  let threw = false;
  try {
    lowerDsl('this is not a valid authorization model');
  } catch {
    threw = true;
  }
  assert(threw);
});

// --- parser fidelity: lowered JSON round-trips through OpenFGA unchanged (ORACLES-gated) --------

if (oraclesEnabled()) {
  test('parser fidelity: lowered DSL is ingested by OpenFGA without semantic change', async () => {
    for (const dsl of [C2_DSL, C6_DSL, C8_DSL]) {
      const model = lowerDsl(dsl);
      const store = (await post('/stores', { name: `rt-${crypto.randomUUID()}` })) as {
        id: string;
      };
      const written = (await post(`/stores/${store.id}/authorization-models`, model)) as {
        authorization_model_id: string;
      };
      const read = (await get(
        `/stores/${store.id}/authorization-models/${written.authorization_model_id}`,
      )) as { authorization_model: { type_definitions: unknown } };
      // OpenFGA stores our model verbatim, adding only inert default annotations (module:"",
      // condition:"", source_info:null). Strip those → must equal exactly what we sent.
      assertEquals(
        stripServerDefaults(read.authorization_model.type_definitions),
        model.type_definitions,
      );
      await fetch(`${OPENFGA_URL}/stores/${store.id}`, { method: 'DELETE' });
    }
  });
}

/** Remove OpenFGA's inert default annotations so the comparison checks semantic fidelity. */
function stripServerDefaults(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripServerDefaults);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (key === 'module' && val === '') continue;
      if (key === 'condition' && val === '') continue;
      if (key === 'object' && val === '') continue; // computedUserset.object default
      if (key === 'source_info' && val === null) continue;
      out[key] = stripServerDefaults(val);
    }
    return out;
  }
  return value;
}

async function post(path: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${OPENFGA_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${path} → ${res.status}: ${await res.text()}`);
  return res.json();
}

async function get(path: string): Promise<unknown> {
  const res = await fetch(`${OPENFGA_URL}${path}`);
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
  return res.json();
}
