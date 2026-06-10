// §9.8 — trace snapshot / approval testing (docs/08 §4.6, blind spot B6). Every other lane asserts the
// final boolean/set; a change that corrupts the RESOLUTION PATH (memo behaviour, traversal order, an extra
// or missing sub-resolution) while preserving the answer slips through. The engine records a resolution
// trace (`Tracer`); this pins that path for canonical cases against a committed golden (imported as JSON, so
// the fast lane needs no runtime perms — matching the corpus goldens). A diff — even with the answer
// unchanged — flags the behavioural drift. Regenerate intentionally with `deno task bake:trace`.

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import { CASES, computeTrace, type TraceSnapshot } from '#eval/trace-cases.ts';
import goldenJson from '#eval/trace.golden.json' with { type: 'json' };

const golden = goldenJson as unknown as Record<string, TraceSnapshot>;

for (const c of CASES) {
  test(`§9.8 trace snapshot: ${c.name}`, async () => {
    const snap = await computeTrace(c);
    assertEquals(
      snap,
      golden[c.name],
      `resolution path drifted for "${c.name}" — review, then regenerate with \`deno task bake:trace\` if intended`,
    );
  });
}
