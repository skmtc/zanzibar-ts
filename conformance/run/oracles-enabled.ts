// Gate for live-oracle tests: ORACLES=1 (`pnpm test:differential`) opts in; the default offline
// fast lane skips oracle-dependent tests.
export function oraclesEnabled(): boolean {
  return process.env.ORACLES === '1';
}

/** Base URL of the OpenFGA HTTP API (docker-compose). */
export const OPENFGA_URL = 'http://localhost:8080';
