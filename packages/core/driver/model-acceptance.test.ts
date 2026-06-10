// §9.11 — model-acceptance differential (docs/08 §4.4, blind spot B4). §8.2 SILENTLY skips generated models
// OpenFGA won't ingest (`fc.pre(openfgaAccepts)`); this turns that skip into an ASSERTED invariant about how
// ours's model validation relates to the canonical engine's.
//
// The invariant of record is `openfga-accepts ⟹ ours-accepts` — ours must run every model the canonical
// engine runs (a false rejection by ours = a broken-compatibility bug). Ours's `buildModel` validation is a
// strict SUBSET of OpenFGA's (dangling refs · assignable ⇔ `this` · duplicate types — but NOT OpenFGA's
// conservative "potential loop" check or arrow-target validation), so on the COHERENT `arbModelGraph` ours
// accepts everything and the implication is vacuous. The teeth are in two lanes:
//   • DEFECT lane (the contrapositive `ours-rejects ⟹ openfga-rejects`): inject one ours-rejected defect,
//     assert OpenFGA rejects it too. A miss = ours over-rejecting a valid canonical model.
//   • LENIENCY lane: characterize the gap — every COHERENT model OpenFGA rejects is explained by the two
//     known OpenFGA-only classes: a dependency cycle (OpenFGA's "potential loop", following computed-userset
//     AND userset-restriction edges) or an arrow whose target ours doesn't validate. An UNEXPLAINED rejection
//     surfaces a model-validation rule ours is blind to (a new blind spot). Empirically (2000 live runs) ours
//     accepts ~98% of what OpenFGA rejects — all within these two sound-at-runtime classes; the rest agree.
//
// Offline lanes prove the generator's premises (ours accepts all coherent / rejects all defective). The
// differential itself is ORACLES-gated (live OpenFGA), inert in the fast lane.

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import { buildModel } from '#model/build.ts';
import {
  arbDefectiveModel,
  arbModelGraph,
  DEFECTS,
  hasArrowAnywhere,
  hasDependencyCycleAnywhere,
} from '@zanzibar-ts/conformance/generate/model-graph';
import type { OpenFgaJsonModel } from '@zanzibar-ts/conformance/ir/openfga-model';
import { OpenFgaDriver } from '@zanzibar-ts/conformance/driver/openfga';
import { oraclesEnabled } from '@zanzibar-ts/conformance/run/oracles-enabled';

const oursAccepts = (model: OpenFgaJsonModel): boolean => buildModel(model).ok;

async function openfgaAccepts(driver: OpenFgaDriver, model: OpenFgaJsonModel): Promise<boolean> {
  const r = await driver.accepts(model);
  if (r.ok) return true;
  if (r.error === 'internal') {
    throw new Error(`infra error validating model: ${JSON.stringify(model)}`);
  }
  return false; // a model-validation rejection (non-`internal` category)
}

// --- offline: the generator's premises -----------------------------------------------------------

test('§9.11 ours ACCEPTS every structurally-coherent model (the leniency baseline)', () => {
  fc.assert(
    fc.property(arbModelGraph, (model) => {
      const built = buildModel(model);
      assert(built.ok, `ours rejected a coherent model:\n${JSON.stringify(model, null, 2)}`);
    }),
    { numRuns: 500 },
  );
});

test('§9.11 ours REJECTS every injected defect (defects are genuine ours-rejections)', () => {
  const exercised = new Set<string>();
  fc.assert(
    fc.property(arbDefectiveModel, ({ model, defect }) => {
      exercised.add(defect);
      const built = buildModel(model);
      assert(!built.ok, `ours accepted a "${defect}" defect:\n${JSON.stringify(model, null, 2)}`);
    }),
    { numRuns: 600 },
  );
  for (const d of DEFECTS) assert(exercised.has(d), `defect "${d}" never exercised`);
});

// --- live: the acceptance differential -----------------------------------------------------------

if (oraclesEnabled()) {
  const RUNS = Number(process.env.FUZZ_RUNS ?? '150');

  test('§9.11 LIVE: ours-rejects ⟹ openfga-rejects (ours never over-rejects a valid model)', async () => {
    const driver = new OpenFgaDriver();
    try {
      await fc.assert(
        fc.asyncProperty(arbDefectiveModel, async ({ model, defect }) => {
          assert(!oursAccepts(model), 'precondition: ours rejects the defect (offline-proven)');
          const accepted = await openfgaAccepts(driver, model);
          assert(
            !accepted,
            `OVER-REJECTION: ours rejects a "${defect}" model OpenFGA ACCEPTS — ours refuses a valid ` +
              `canonical model:\n${JSON.stringify(model, null, 2)}`,
          );
        }),
        { numRuns: RUNS },
      );
    } finally {
      await driver.reset();
    }
  });

  test('§9.11 LIVE: every coherent model OpenFGA rejects is EXPLAINED (cycle ∨ arrow)', async () => {
    // The leniency gap, asserted: ours accepts every coherent model, OpenFGA does not. Each OpenFGA
    // rejection must fall into one of the two classes ours knowingly doesn't statically validate — a
    // dependency cycle (computed-userset OR userset-restriction edges; OpenFGA's "potential loop") or an
    // arrow (OpenFGA validates the target relation on the followed type, ours doesn't). An UNEXPLAINED
    // rejection means OpenFGA enforces a model-validation rule ours is blind to — a new blind spot to close.
    const driver = new OpenFgaDriver();
    const tally = { accepted: 0, cycle: 0, arrow: 0, both: 0 };
    try {
      await fc.assert(
        fc.asyncProperty(arbModelGraph, async (model) => {
          if (await openfgaAccepts(driver, model)) {
            tally.accepted++;
            return;
          }
          const cyc = hasDependencyCycleAnywhere(model);
          const arr = hasArrowAnywhere(model);
          if (cyc && arr) tally.both++;
          else if (cyc) tally.cycle++;
          else if (arr) tally.arrow++;
          assert(
            cyc || arr,
            `UNEXPLAINED rejection — OpenFGA rejects a coherent model with no dependency cycle and no ` +
              `arrow; ours validates neither, so this is a model-rule blind spot:\n` +
              `${JSON.stringify(model, null, 2)}`,
          );
        }),
        { numRuns: RUNS },
      );
    } finally {
      await driver.reset();
    }
    const rejected = tally.cycle + tally.arrow + tally.both;
    console.error(
      `[§9.11] coherent: accepted ${tally.accepted}, rejected ${rejected} ` +
        `(cycle-only ${tally.cycle}, arrow-only ${tally.arrow}, both ${tally.both})`,
    );
    assert(
      rejected > 0,
      'differential vacuous: OpenFGA rejected no coherent model (gap not exercised)',
    );
  });
}
