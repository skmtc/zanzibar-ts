// Harness self-coverage gate (CHECKLIST §8.7). Companion to the G3 core gate (`check-coverage.ts`): the
// honest-oracle harness is only trustworthy if it is itself exercised, so this floors the branch coverage
// of `conformance/` — the reference evaluator, the Datalog oracle, the IR/normalize/translate/runner/loader
// machinery, the corpus importer, and the gates.
//
// The two LIVE network drivers (`driver/openfga.ts`, `driver/spicedb.ts`) are EXCLUDED: their real branches
// only execute under `ORACLES=1` (the heavy lane), so an offline floor over them would be meaningless. The
// five-way differential covers them live. Everything else is exercised offline by the fast-lane suite.
//
// Run AFTER producing a conformance coverage profile:
//   deno task cover:conf         (rm -rf cov-conf && deno test --coverage=cov-conf conformance/)
//   deno task cover:conf:check   (this script)
// Needs --allow-run=deno --allow-read.

const THRESHOLD = 82; // floor; measured ~86.6% branch offline (excl. live drivers). Raise only deliberately.
const COVERAGE_DIR = 'cov-conf';
const EXCLUDE = 'conformance/driver/(openfga|spicedb)\\.ts';

// deno-lint-ignore no-control-regex -- intentionally strips the ESC (\x1b) ANSI color sequences.
const ANSI = /\x1b\[[0-9;]*m/g;

const cmd = new Deno.Command('deno', {
  args: ['coverage', COVERAGE_DIR, '--include=conformance/', `--exclude=${EXCLUDE}`],
  stdout: 'piped',
  stderr: 'piped',
});
const { code, stdout, stderr } = await cmd.output();
if (code !== 0) {
  console.error('✗ `deno coverage` failed — did you run `deno task cover:conf` first?');
  console.error(new TextDecoder().decode(stderr));
  Deno.exit(1);
}

const table = new TextDecoder().decode(stdout).replace(ANSI, '');
const row = table.split('\n').find((l) => l.includes('All files'));
if (row === undefined) {
  console.error('✗ could not find the "All files" row in coverage output');
  Deno.exit(1);
}

// `| All files | 86.6 | 94.6 | 91.4 |` → cells: ['', 'All files', '86.6'(branch), '94.6'(fn), '91.4'(line)]
const cells = row.split('|').map((c) => c.trim());
const branch = Number.parseFloat(cells[2] ?? '');
if (!Number.isFinite(branch)) {
  console.error(`✗ could not parse branch coverage from: ${row.trim()}`);
  Deno.exit(1);
}

if (branch < THRESHOLD) {
  console.error(
    `✗ conformance branch coverage ${branch}% is below the ${THRESHOLD}% floor (harness self-coverage)`,
  );
  Deno.exit(1);
}
console.log(
  `✓ conformance branch coverage ${branch}% ≥ ${THRESHOLD}% floor (harness self-coverage)`,
);
