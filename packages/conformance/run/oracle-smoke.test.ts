import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import { OPENFGA_URL, oraclesEnabled } from '#run/oracles-enabled.ts';

// Gated behind ORACLES=1 (`pnpm test:differential`) so the offline fast lane skips it.
test.skipIf(!oraclesEnabled())('OpenFGA oracle is reachable and SERVING', async () => {
  const res = await fetch(`${OPENFGA_URL}/healthz`);
  const body: unknown = await res.json();
  assertEquals(
    typeof body === 'object' && body !== null && 'status' in body ? body.status : undefined,
    'SERVING',
  );
});
