import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/core',
      'packages/conformance',
      'packages/dsl',
      {
        test: {
          name: 'doc',
          include: ['apps/examples/doc-tests/**/*.test.ts'],
        },
      },
      {
        // scratch space for trying the library inside this repo (see README "Install"):
        // drop a *.test.ts directly in apps/examples/ and `npx vitest run --project playground`
        test: {
          name: 'playground',
          include: ['apps/examples/*.test.ts'],
        },
      },
    ],
  },
});
