import { defineConfig } from 'vitest/config';

// Live-oracle runs (ORACLES=1) drive shared Docker containers and 300-seed fuzz lanes: they need a
// long timeout, and `pnpm test:differential` serializes files (--no-file-parallelism) so concurrent
// cases cannot clobber the single SpiceDB schema namespace. Offline stays generous but bounded
// (Deno had no per-test timeout at all).
export default defineConfig({
  test: {
    name: 'conformance',
    testTimeout: process.env.ORACLES === '1' ? 900_000 : 120_000,
  },
});
