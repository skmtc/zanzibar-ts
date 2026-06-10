// Differential fuzzing — live oracles in the GENERATED loop (CHECKLIST §8.2). The single biggest
// multiplier: machine-generated models run against the CANONICAL engine (OpenFGA) + SpiceDB + the
// Datalog oracle + the reference, not just ours-vs-reference. Where `core/eval/property*.test.ts` fuzz
// ours against the reference offline, this fuzzes the SAME generators through the full five-way live
// differential, so a divergence anyone of the five disagrees on is caught and fast-check shrinks it to a
// minimal model + tuples + query.
//
// HEAVY lane only: gated on `oraclesEnabled()` (ORACLES=1 + --allow-env, the `deno task test:differential`
// lane). Inert in the offline fast lane — no Docker, no network. Bring up oracles first:
//   deno task oracles:up && deno task test:differential   (then deno task oracles:down)
// Seed floor via FUZZ_RUNS (default 300; the nightly lane cranks it to several thousand).
//
// `core → conformance` import IN A TEST (drivers + generators) — allowed; the honest-oracle boundary
// forbids the engine RUNTIME from importing conformance, not the test suite.
//
// FIRST-RUN NOTE: this loop has never executed against live oracles in this environment (Docker is
// sandboxed here). The first live run is a TRIAGE gate — any divergence it surfaces is either a real bug
// (freeze it as a golden + a G2 mutant, the G4 loop) or a documented by-design divergence (fence it, e.g.
// the SpiceDB cyclic / wildcard×exclusion classes in matrix §5). Cyclic-schema models are already fenced.

import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type {
  CheckAssertion,
  ListObjectsAssertion,
  Stage,
  TestSuite,
} from '@zanzibar-ts/conformance/ir/types';
import type { OpenFgaJsonModel, Tuple } from '@zanzibar-ts/conformance/ir/types';
import {
  arbRichScenario,
  arbScenario,
  arbTtuScenario,
} from '@zanzibar-ts/conformance/generate/arbitraries';
import { runDifferential } from '@zanzibar-ts/conformance/run/runner';
import { ReferenceDriver } from '@zanzibar-ts/conformance/driver/reference';
import { OpenFgaDriver } from '@zanzibar-ts/conformance/driver/openfga';
import { SpiceDbDriver } from '@zanzibar-ts/conformance/driver/spicedb';
import { DatalogDriver } from '@zanzibar-ts/conformance/driver/datalog';
import { hasSchemaCycle } from '@zanzibar-ts/conformance/ir/model-cycle';
import { hasDataCycle } from '@zanzibar-ts/conformance/ir/data-cycle';
import { oraclesEnabled } from '@zanzibar-ts/conformance/run/oracles-enabled';
import type { Driver } from '@zanzibar-ts/conformance/driver/types';
import { OursDriver } from '#driver/ours.ts';

interface CheckQuery {
  readonly object: string;
  readonly relation: string;
  readonly user: string;
}
interface ListQuery {
  readonly user: string;
  readonly type: string;
  readonly relation: string;
}

/** One generated scenario → a single-case suite the runner can drive (differential ignores the
 * placeholder expectations — it compares drivers against each other, not against baked truth). */
function toSuite(
  name: string,
  model: OpenFgaJsonModel,
  tuples: readonly Tuple[],
  checks: readonly CheckQuery[],
  lists: readonly ListQuery[],
): TestSuite {
  const checkAssertions: CheckAssertion[] = checks.map((tuple) => ({
    tuple,
    expectation: 'false',
  }));
  const listObjectsAssertions: ListObjectsAssertion[] = lists.map((request) => ({
    request,
    expectation: [],
  }));
  const stage: Stage = { model: { json: model }, tuples, checkAssertions, listObjectsAssertions };
  return { tests: [{ name, stages: [stage] }] };
}

function divergence(model: OpenFgaJsonModel, tuples: readonly Tuple[], failures: unknown): string {
  return `DIVERGENCE (minimal after shrink):\n${JSON.stringify(
    { model, tuples, failures },
    null,
    2,
  )}`;
}

const RUNS = oraclesEnabled() ? Number(process.env.FUZZ_RUNS ?? '300') : 0;

if (oraclesEnabled()) {
  // One shared driver set, reused across scenarios — the runner resets + reloads the model per case.
  // OpenFGA is held concretely too, so the C1–C8 lane can gate generated models on its acceptance
  // (the canonical model authority, Key Decision #1) before the differential runs.
  const openfga = new OpenFgaDriver();
  const drivers: readonly Driver[] = [
    new ReferenceDriver(),
    openfga,
    new OursDriver(),
    new SpiceDbDriver(),
    new DatalogDriver(),
  ];
  const names = drivers.map((d) => d.name).join(', ');

  // A model OpenFGA refuses to ingest (e.g. its conservative "potential loop" check on some acyclic
  // computed-userset chains the brute-force generator produces) is OUT OF the generated common core —
  // skip it. An infra error (category `internal`) fails loudly instead of silently skipping the lane.
  const openfgaAcceptsOrSkip = async (model: OpenFgaJsonModel): Promise<void> => {
    const verdict = await openfga.accepts(model);
    if (!verdict.ok) {
      assert(
        verdict.error !== 'internal',
        `OpenFGA infra error gating fuzz model: ${verdict.error}`,
      );
      fc.pre(false); // canonical engine rejects the model — not a divergence
    }
  };

  test(`fuzz five-way differential [${names}]: C1–C8 generated models (${RUNS} seeds)`, async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async (s) => {
        fc.pre(!hasSchemaCycle(s.model)); // cyclic schemas are a documented divergence (matrix §5)
        await openfgaAcceptsOrSkip(s.model); // and skip models the canonical engine won't ingest
        const relations = [...new Set(s.checks.map((c) => c.relation))];
        const users = [...new Set(s.checks.map((c) => c.user))];
        const checks = s.checks.map((c) => ({
          object: 'document:1',
          relation: c.relation,
          user: c.user,
        }));
        const lists = relations.flatMap((relation) =>
          users.map((user) => ({ user, type: 'document', relation })),
        );
        const report = await runDifferential(
          toSuite('fuzz-c18', s.model, s.tuples, checks, lists),
          drivers,
        );
        assert(report.failures.length === 0, divergence(s.model, s.tuples, report.failures));
      }),
      { numRuns: RUNS },
    );
  });

  test(`fuzz five-way differential [${names}]: TTU generated models (${RUNS} seeds)`, async () => {
    await fc.assert(
      fc.asyncProperty(arbTtuScenario, async (s) => {
        fc.pre(!hasSchemaCycle(s.model));
        const lists = s.listObjects.map((l) => ({
          user: l.user,
          type: 'document',
          relation: 'viewer',
        }));
        const report = await runDifferential(
          toSuite('fuzz-ttu', s.model, s.tuples, s.checks, lists),
          drivers,
        );
        assert(report.failures.length === 0, divergence(s.model, s.tuples, report.failures));
      }),
      { numRuns: RUNS },
    );
  });

  test(`fuzz five-way differential [${names}]: rich generated models (${RUNS} seeds)`, async () => {
    await fc.assert(
      fc.asyncProperty(arbRichScenario, async (s) => {
        // RICH_MODEL is a FIXED, legal schema (nested-group recursion is supported by all five engines —
        // verified live), so `hasSchemaCycle` is a false positive here. The real matrix §5 fence for this
        // lane is cyclic membership DATA (g0↔g1), on which SpiceDB's listObjects errors by design.
        fc.pre(!hasDataCycle(s.tuples));
        const report = await runDifferential(
          toSuite('fuzz-rich', s.model, s.tuples, s.checks, s.listObjects),
          drivers,
        );
        assert(report.failures.length === 0, divergence(s.model, s.tuples, report.failures));
      }),
      { numRuns: RUNS },
    );
  });
}

// Offline fast lane: register an explicit skip so the file is not empty (vitest rejects
// test files that register nothing; Deno reported these as ignored).
if (!oraclesEnabled()) {
  test.skip('requires live oracles (ORACLES=1)', () => {});
}
