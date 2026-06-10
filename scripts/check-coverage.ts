// G3 branch-coverage gate (CHECKLIST §7 / §G3). Fails if `core/`'s branch coverage drops below the
// recorded floor. Run AFTER producing a coverage profile:
//   pnpm cover         (vitest --project core with v8 coverage → coverage/coverage-summary.json)
//   pnpm cover:check   (this script)

import { readFileSync } from 'node:fs';

// Floor recalibrated for the Node migration (§17.4, 2026-06-10): vitest's v8/AST-aware branch
// counting is stricter than the previous toolchain's counter (the same suite measured 94.1%
// before, 87.5% under v8). The gate's job is regression detection against the CURRENT tool's baseline.
const THRESHOLD = 85;
const SUMMARY = 'coverage/coverage-summary.json';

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
  console.error(`✗ ${SUMMARY} not found — did you run \`pnpm cover\` first?`);
  process.exit(1);
}

const parsed: unknown = JSON.parse(raw);
if (!isCoverageSummary(parsed)) {
  console.error(`✗ could not parse total branch coverage from ${SUMMARY}`);
  process.exit(1);
}

const branch = parsed.total.branches.pct;
if (branch < THRESHOLD) {
  console.error(`✗ core branch coverage ${branch}% is below the ${THRESHOLD}% floor (G3)`);
  process.exit(1);
}
console.log(`✓ core branch coverage ${branch}% ≥ ${THRESHOLD}% floor (G3)`);
