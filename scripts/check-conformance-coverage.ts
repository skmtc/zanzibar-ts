// Harness self-coverage gate (CHECKLIST §8.7). Companion to the G3 core gate (`check-coverage.ts`): the
// honest-oracle harness is only trustworthy if it is itself exercised, so this floors the branch coverage
// of `conformance/` — the reference evaluator, the Datalog oracle, the IR/normalize/translate/runner/loader
// machinery, the corpus importer, and the gates.
//
// The two LIVE network drivers (`driver/openfga.ts`, `driver/spicedb.ts`) are EXCLUDED (via the `cover:conf`
// script's --coverage.exclude): their real branches only execute under `ORACLES=1` (the heavy lane), so an
// offline floor over them would be meaningless. The five-way differential covers them live.
//
// Run AFTER producing a conformance coverage profile:
//   pnpm cover:conf         (vitest --project conformance with v8 coverage → cov-conf/coverage-summary.json)
//   pnpm cover:conf:check   (this script)

import { readFileSync } from 'node:fs';

// Floor recalibrated for the Node migration (§17.4, 2026-06-10): vitest's v8/AST-aware branch
// counting is stricter than the previous toolchain's counter (the same suite measured 86.6%
// before, 77.3% under v8).
const THRESHOLD = 75;
const SUMMARY = 'cov-conf/coverage-summary.json';

interface CoverageMetric {
  readonly pct: number;
}
interface CoverageSummary {
  readonly total: { readonly branches: CoverageMetric };
}

function isCoverageSummary(value: unknown): value is CoverageSummary {
  if (typeof value !== 'object' || value === null || !('total' in value)) return false;
  const total: unknown = value.total;
  if (typeof total !== 'object' || total === null || !('branches' in total)) return false;
  const branches: unknown = total.branches;
  return (
    typeof branches === 'object' &&
    branches !== null &&
    'pct' in branches &&
    typeof branches.pct === 'number'
  );
}

let raw: string;
try {
  raw = readFileSync(SUMMARY, 'utf8');
} catch {
  console.error(`✗ ${SUMMARY} not found — did you run \`pnpm cover:conf\` first?`);
  process.exit(1);
}

const parsed: unknown = JSON.parse(raw);
if (!isCoverageSummary(parsed)) {
  console.error(`✗ could not parse total branch coverage from ${SUMMARY}`);
  process.exit(1);
}

const branch = parsed.total.branches.pct;
if (branch < THRESHOLD) {
  console.error(
    `✗ conformance branch coverage ${branch}% is below the ${THRESHOLD}% floor (harness self-coverage)`,
  );
  process.exit(1);
}
console.log(
  `✓ conformance branch coverage ${branch}% ≥ ${THRESHOLD}% floor (harness self-coverage)`,
);
