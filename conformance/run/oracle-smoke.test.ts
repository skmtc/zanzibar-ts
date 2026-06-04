import { assertEquals } from '@std/assert';
import { OPENFGA_URL, oraclesEnabled } from '@/run/oracles-enabled.ts';

// Gated behind ORACLES=1 (deno task test:differential) so the offline fast lane skips it.
Deno.test({
  name: 'OpenFGA oracle is reachable and SERVING',
  ignore: !oraclesEnabled(),
  fn: async () => {
    const res = await fetch(`${OPENFGA_URL}/healthz`);
    const body: { status?: string } = await res.json();
    assertEquals(body.status, 'SERVING');
  },
});
