import { test } from 'vitest';
import fc from 'fast-check';
import { assert } from '@zanzibar-ts/testkit';
import type { TestSuite } from '#ir/types.ts';
import { arbModel, arbScenario, buildModel } from '#generate/arbitraries.ts';
import { validateAndLintSuite } from '#ir/scope-lint.ts';
import { isCommonCore } from '#corpus/scope.ts';
import { ReferenceDriver } from '#driver/reference.ts';
import { OpenFgaDriver } from '#driver/openfga.ts';
import { toCheckTriState } from '#normalize/compare.ts';
import { oraclesEnabled } from '#run/oracles-enabled.ts';

// Offline: the generator only ever emits structurally-valid, in-scope, acyclic C1–C8 models.
test('generator: every model validates + is in-scope C1–C8', () => {
  fc.assert(
    fc.property(arbModel, (model) => {
      const suite: TestSuite = {
        tests: [{ name: 'gen', stages: [{ model: { json: model }, tuples: [] }] }],
      };
      return validateAndLintSuite(suite).ok && isCommonCore(model);
    }),
    { numRuns: 1000 },
  );
});

test('generator: all-computed ops still fall back to a direct base (r0 assignable)', () => {
  assert(buildModel(['intersection', 'exclusion', 'computed']).assignable.length >= 1);
});

// Heavy lane: the generated scenarios agree reference == OpenFGA; fast-check shrinks any divergence.
if (oraclesEnabled()) {
  test('generator: reference == openfga on random C1–C8 scenarios', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async ({ model, tuples, checks }) => {
        const reference = new ReferenceDriver();
        const openfga = new OpenFgaDriver();
        await reference.loadModel(model);
        // OpenFGA is the canonical MODEL authority (§9.11): its conservative "potential loop" static
        // check rejects some computed-userset chains the other engines accept. A model it rejects is
        // OUT OF SCOPE for the live leg, not a divergence — skip it (the fuzz-differential lane does
        // the same via `accepts`). An `internal` category is a real infra failure: fail loudly.
        const accepted = await openfga.accepts(model);
        if (!accepted.ok) {
          await openfga.reset();
          if (accepted.error === 'internal') {
            throw new Error('openfga infra failure while loading a generated model');
          }
          return true;
        }
        await reference.writeTuples(tuples);
        await openfga.writeTuples(tuples);
        try {
          for (const c of checks) {
            const request = { object: 'document:1', relation: c.relation, user: c.user };
            const r = toCheckTriState(await reference.check(request));
            const o = toCheckTriState(await openfga.check(request));
            if (r !== o) return false;
          }
          return true;
        } finally {
          await openfga.reset(); // drop the per-run store
        }
      }),
      { numRuns: 60 },
    );
    assert(true);
  });
}
