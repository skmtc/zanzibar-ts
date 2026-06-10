import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'core',
      'conformance',
      'dsl',
      {
        test: {
          name: 'doc',
          include: ['examples/doc-tests/**/*.test.ts'],
        },
      },
    ],
  },
});
