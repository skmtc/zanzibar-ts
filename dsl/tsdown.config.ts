import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';

// Entry points = the package's public `exports` map (TS sources only; JSON assets pass through).
const pkg: { exports: Record<string, string> } = JSON.parse(readFileSync('package.json', 'utf8'));
const entry = Object.values(pkg.exports).filter((p) => p.endsWith('.ts'));

export default defineConfig({
  entry,
  format: 'esm',
  dts: true,
  unbundle: true,
  outDir: 'dist',
});
