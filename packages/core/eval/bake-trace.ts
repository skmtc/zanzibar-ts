// §9.8 golden baker — regenerates `trace.golden.json` from the current engine behaviour. Run DELIBERATELY
// after a reviewed change to the resolution path: `deno task bake:trace`. Imported by no test, so it never
// enters the bundle or the coverage report.

import { writeFile } from 'node:fs/promises';
import { CASES, computeTrace, type TraceSnapshot } from '#eval/trace-cases.ts';

const out: Record<string, TraceSnapshot> = {};
for (const c of CASES) out[c.name] = await computeTrace(c);
await writeFile(
  new URL('./trace.golden.json', import.meta.url),
  `${JSON.stringify(out, null, 2)}\n`,
);
console.log(`baked ${CASES.length} trace snapshot(s) → core/eval/trace.golden.json`);
