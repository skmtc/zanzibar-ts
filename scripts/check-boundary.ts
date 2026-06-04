// Honest-oracle boundary enforcement (CHECKLIST §7 / Issues P2). The architecture invariant: nothing
// under `conformance/` may import `@zts/core` — the brute-force reference must interpret OpenFGA JSON
// INDEPENDENTLY of the engine, or a shared bug could mask a divergence. The ONE allowed bridge is the
// ours-driver, which lives in `@zts/core` (so the dependency direction is `core → conformance`, never
// the reverse). This script fails CI if that direction is ever violated.
//
// Run: `deno task check:boundary` (needs --allow-read). Matches import/export specifiers — not prose
// (comments like "must not import @zts/core" are fine).
//
// Usage note: run from the workspace root (paths are relative to cwd).

const CONFORMANCE_DIR = 'conformance';

// `... from "@zts/core..."` or `import("@zts/core...")` — an actual module specifier, any sub-path.
const IMPORT_RE = /(?:from|import)\s*\(?\s*['"]@zts\/core(?:\/[^'"]*)?['"]/;

interface Violation {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

async function* walk(dir: string): AsyncGenerator<string> {
  for await (const entry of Deno.readDir(dir)) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory) {
      yield* walk(path);
    } else if (entry.isFile && (path.endsWith('.ts') || path.endsWith('.tsx'))) {
      yield path;
    }
  }
}

const violations: Violation[] = [];
for await (const file of walk(CONFORMANCE_DIR)) {
  const lines = (await Deno.readTextFile(file)).split('\n');
  lines.forEach((text, i) => {
    if (IMPORT_RE.test(text)) violations.push({ file, line: i + 1, text: text.trim() });
  });
}

if (violations.length > 0) {
  console.error(
    `✗ honest-oracle boundary VIOLATED — conformance/ must not import @zts/core (${violations.length}):`,
  );
  for (const v of violations) console.error(`  ${v.file}:${v.line}  ${v.text}`);
  Deno.exit(1);
}

console.log('✓ honest-oracle boundary intact — no conformance/ → @zts/core imports');
