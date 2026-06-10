// Doc-test extraction (§17.4) — the Node replacement for `deno test --doc`. Every fenced ```ts block
// in the listed markdown files AND in the JSDoc of the listed source files is extracted into a
// generated vitest file under examples/doc-tests/ (gitignored), with the block's top-level imports
// hoisted out and the body wrapped in a `test()`. Blocks fenced as ```ts ignore are skipped (same
// contract as Deno's doc tester). Run via `pnpm test:doc`.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { globSync } from 'node:fs';

const OUT_DIR = 'apps/examples/doc-tests';

const MARKDOWN = [
  'README.md',
  'packages/core/README.md',
  'packages/dsl/README.md',
  'packages/model/README.md',
  ...globSync('docs/guide/concepts/*.md'),
  ...globSync('docs/guide/recipes/*.md'),
  ...globSync('docs/guide/reference/*.md'),
  ...globSync('docs/guide/deploy/*.md'),
];
const JSDOC_SOURCES = [
  'packages/core/mod.ts',
  'packages/core/model/define.ts',
  'packages/dsl/mod.ts',
];

interface Block {
  readonly source: string; // file the block came from
  readonly index: number; // nth runnable block in that file
  readonly code: string;
}

/** Fenced ```ts blocks in markdown text; ```ts ignore (or any extra marker) is skipped. */
function markdownBlocks(source: string, text: string): Block[] {
  const blocks: Block[] = [];
  const re = /^```ts[ \t]*([^\n`]*)\n([\s\S]*?)^```[ \t]*$/gm;
  for (let m = re.exec(text), i = 0; m !== null; m = re.exec(text)) {
    const marker = (m[1] ?? '').trim();
    const code = m[2] ?? '';
    if (marker.length > 0) continue; // `ignore` (or anything else) ⇒ not runnable
    blocks.push({ source, index: i++, code });
  }
  return blocks;
}

/** Fenced ```ts blocks inside JSDoc comments: strip the leading `* ` line prefix first. */
function jsdocBlocks(source: string, text: string): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  for (const comment of text.match(/\/\*\*[\s\S]*?\*\//g) ?? []) {
    const stripped = comment
      .split('\n')
      .map((line) => line.replace(/^\s*\* ?/, ''))
      .join('\n');
    for (const b of markdownBlocks(source, stripped)) {
      blocks.push({ ...b, index: i++ });
    }
  }
  return blocks;
}

/** Split a self-contained block into its top-level import statements and the runnable body. */
function splitImports(code: string): { imports: string; body: string } {
  const importLines: string[] = [];
  const bodyLines: string[] = [];
  const lines = code.split('\n');
  let inImport = false;
  for (const line of lines) {
    if (inImport) {
      importLines.push(line);
      if (/;\s*$/.test(line)) inImport = false;
      continue;
    }
    if (/^import\b/.test(line)) {
      importLines.push(line);
      if (!/;\s*$/.test(line)) inImport = true;
      continue;
    }
    bodyLines.push(line);
  }
  return { imports: importLines.join('\n'), body: bodyLines.join('\n') };
}

const slug = (s: string): string => s.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

let count = 0;
const emit = (b: Block): void => {
  const { imports, body } = splitImports(b.code);
  const indented = body
    .split('\n')
    .map((l) => (l.length > 0 ? `  ${l}` : l))
    .join('\n')
    .replace(/\n+$/, '\n');
  const file = `${OUT_DIR}/${slug(b.source)}-${b.index}.test.ts`;
  writeFileSync(
    file,
    `// AUTO-GENERATED from ${b.source} (block ${b.index}) by scripts/extract-doc-tests.ts — do not edit.
import { test } from 'vitest';
${imports}${imports.length > 0 ? '\n' : ''}
test(${JSON.stringify(`${b.source} block ${b.index}`)}, async () => {
${indented}});
`,
  );
  count++;
};

for (const path of MARKDOWN) {
  for (const b of markdownBlocks(path, readFileSync(path, 'utf8'))) emit(b);
}
for (const path of JSDOC_SOURCES) {
  for (const b of jsdocBlocks(path, readFileSync(path, 'utf8'))) emit(b);
}

console.log(`✓ extracted ${count} doc-test blocks → ${OUT_DIR}`);
