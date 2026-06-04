// Gate for live-oracle tests. Returns true only when ORACLES=1 AND env access is permitted, so the
// default fast lane (`deno test`, no --allow-env) treats oracle tests as ignored rather than erroring.
export function oraclesEnabled(): boolean {
  try {
    return Deno.env.get('ORACLES') === '1';
  } catch {
    return false; // no --allow-env ⇒ offline fast lane ⇒ skip oracle-dependent tests
  }
}

/** Base URL of the OpenFGA HTTP API (docker-compose). */
export const OPENFGA_URL = 'http://localhost:8080';
