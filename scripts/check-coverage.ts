// G3 branch-coverage gate (CHECKLIST §7 / §G3). Fails if `core/`'s branch coverage drops below the
// recorded floor. Run AFTER producing a coverage profile:
//   deno test --coverage=coverage core/        (the `cover` task)
//   deno task cover:check                       (this script)
// Deno has no built-in coverage-threshold flag, so this shells out to `deno coverage` and parses the
// "All files" branch percentage. Needs --allow-run=deno --allow-read.

const THRESHOLD = 90; // floor; measured ~94% (Phase 6). Raise only deliberately.
const COVERAGE_DIR = 'coverage';

// deno-lint-ignore no-control-regex -- intentionally strips the ESC (\x1b) ANSI color sequences.
const ANSI = /\x1b\[[0-9;]*m/g;

const cmd = new Deno.Command('deno', {
  args: ['coverage', COVERAGE_DIR, '--include=core/'],
  stdout: 'piped',
  stderr: 'piped',
});
const { code, stdout, stderr } = await cmd.output();
if (code !== 0) {
  console.error('✗ `deno coverage` failed — did you run `deno task cover` first?');
  console.error(new TextDecoder().decode(stderr));
  Deno.exit(1);
}

const table = new TextDecoder().decode(stdout).replace(ANSI, '');
const row = table.split('\n').find((l) => l.includes('All files'));
if (row === undefined) {
  console.error('✗ could not find the "All files" row in coverage output');
  Deno.exit(1);
}

// `| All files | 94.1 | 98.5 | 96.1 |` → cells: ['', 'All files', '94.1', '98.5', '96.1', '']
const cells = row.split('|').map((c) => c.trim());
const branch = Number.parseFloat(cells[2] ?? '');
if (!Number.isFinite(branch)) {
  console.error(`✗ could not parse branch coverage from: ${row.trim()}`);
  Deno.exit(1);
}

if (branch < THRESHOLD) {
  console.error(`✗ core branch coverage ${branch}% is below the ${THRESHOLD}% floor (G3)`);
  Deno.exit(1);
}
console.log(`✓ core branch coverage ${branch}% ≥ ${THRESHOLD}% floor (G3)`);
