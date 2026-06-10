import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

// §10.6 — the real-D1 smoke runs INSIDE workerd via @cloudflare/vitest-pool-workers (docs/08 B7:
// test the deployed artifact, not just the source). `wrangler.toml` supplies the worker under test
// (`main = dist/index.mjs`, the BUNDLED artifact — run `pnpm bundle:worker` first) and the real D1
// binding; `SELF.fetch` in the tests dispatches to it through workerd's HTTP boundary.
//
// The smoke is one sequential narrative (model v1 → tuples → consistency token → v2 narrowing →
// second tenant): tests in the file run in order in one worker, sharing one D1, and storage is
// ephemeral per `vitest run` (the pool's default behaviour).
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      // nodejs_compat is for the TEST runner only (vitest needs node built-ins inside workerd);
      // the deployed worker (wrangler.toml) stays flag-free.
      miniflare: { compatibilityFlags: ['nodejs_compat'] },
    }),
  ],
  test: {
    name: 'worker',
    include: ['test/**/*.test.ts'],
  },
});
