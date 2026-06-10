// The boundary check is itself under test (TRUST.md's "proven to trip" claim, made auditable
// in-repo after a 2026-06-10 security review found it only provable from the out-of-repo tracker).
// Plants a violating import under packages/conformance/ in BOTH evadable forms — the package
// specifier and a relative path that resolves into packages/core/ — and asserts the tripwire trips
// with the planted file named, then that the tree is clean again once the plant is removed.
//
// Honest-oracle note: this file does NOT import @zanzibar-ts/core — it spawns the checker as a child
// process and plants throwaway `.tmp.ts` files (never collected by vitest, deleted in finally).
// The planted sources are assembled from fragments so this test file's own literals don't read as
// import statements to the checker.

import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'vitest';
import { assert } from '@zanzibar-ts/testkit';

const ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT = resolve(ROOT, 'scripts/check-boundary.ts');

const CORE_PACKAGE_SPECIFIER = ['@zanzibar-ts', 'core'].join('/');
const CORE_RELATIVE_SPECIFIER = ['..', 'core', 'mod.ts'].join('/');
const violatingImport = (specifier: string): string =>
  ['import { createEngine } from ', `'${specifier}';`, '\nvoid createEngine;\n'].join('');

interface RunResult {
  readonly status: number;
  readonly output: string;
}

function runChecker(): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: 'utf8' });
    return { status: 0, output: stdout };
  } catch (e) {
    const failure = e as { status?: number; stdout?: string; stderr?: string };
    return {
      status: failure.status ?? -1,
      output: `${failure.stdout ?? ''}${failure.stderr ?? ''}`,
    };
  }
}

function assertTripsOn(name: string, specifier: string): void {
  const plant = resolve(import.meta.dirname, name);
  writeFileSync(plant, violatingImport(specifier));
  try {
    const tripped = runChecker();
    assert(tripped.status === 1, `tripwire must trip (exit 1), got ${tripped.status}`);
    assert(tripped.output.includes(name), `output must name the planted file: ${tripped.output}`);
    assert(tripped.output.includes(specifier), `output must show the specifier: ${tripped.output}`);
  } finally {
    rmSync(plant, { force: true });
  }
}

test('boundary tripwire: clean tree passes', () => {
  const clean = runChecker();
  assert(clean.status === 0, `clean tree must pass, got ${clean.status}: ${clean.output}`);
  assert(clean.output.includes('boundary intact'), clean.output);
});

test('boundary tripwire: trips on a planted PACKAGE-specifier import', () => {
  assertTripsOn('.tripwire-package.tmp.ts', CORE_PACKAGE_SPECIFIER);
});

test('boundary tripwire: trips on a planted RELATIVE import resolving into packages/core/', () => {
  assertTripsOn('.tripwire-relative.tmp.ts', CORE_RELATIVE_SPECIFIER);
});

test('boundary tripwire: clean again after the plants are removed', () => {
  assert(runChecker().status === 0, 'tree must be clean after plant removal');
});
