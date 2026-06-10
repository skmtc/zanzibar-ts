// Honest-oracle boundary enforcement (CHECKLIST §7 / Issues P2). The architecture invariant: nothing
// under `conformance/` may import `@zanzibar-ts/core` — the brute-force reference must interpret OpenFGA JSON
// INDEPENDENTLY of the engine, or a shared bug could mask a divergence. The ONE allowed bridge is the
// ours-driver, which lives in `@zanzibar-ts/core` (so the dependency direction is `core → conformance`, never
// the reverse). This script fails CI if that direction is ever violated.
//
// Run: `pnpm check:boundary`. Matches import/export specifiers — not prose
// (comments like "must not import @zanzibar-ts/core" are fine).
//
// Usage note: run from the workspace root (paths are relative to cwd).

import { readdirSync, readFileSync } from 'node:fs';

const CONFORMANCE_DIR = 'packages/conformance';

// `... from "@zanzibar-ts/core..."` or `import("@zanzibar-ts/core...")` — an actual module specifier, any sub-path.
const IMPORT_RE = /(?:from|import)\s*\(?\s*['"]@zanzibar-ts\/core(?:\/[^'"]*)?['"]/;

interface Violation {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      yield* walk(path);
    } else if (entry.isFile() && (path.endsWith('.ts') || path.endsWith('.tsx'))) {
      yield path;
    }
  }
}

const violations: Violation[] = [];
for (const file of walk(CONFORMANCE_DIR)) {
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((text, i) => {
    if (IMPORT_RE.test(text)) violations.push({ file, line: i + 1, text: text.trim() });
  });
}

if (violations.length > 0) {
  console.error(
    `✗ honest-oracle boundary VIOLATED — conformance/ must not import @zanzibar-ts/core (${violations.length}):`,
  );
  for (const v of violations) console.error(`  ${v.file}:${v.line}  ${v.text}`);
  process.exit(1);
}

console.log('✓ honest-oracle boundary intact — no conformance/ → @zanzibar-ts/core imports');
