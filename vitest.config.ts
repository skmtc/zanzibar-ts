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
    ],
  },
});
