// §9.20 — coverage-guided fuzzing of buildModel (model VALIDATION). Two input shapes, both buffer-driven so
// libFuzzer can evolve them from coverage feedback:
//   • a GRAMMAR tree (bounded depth) — explores operator combinations (union/intersection/difference/computed/
//     arrow nestings) that the §2.3 random generator reaches only shallowly;
//   • a DEEPLY-NESTED chain whose depth the fuzzer drives UP — probes recursion / stack safety.
// INVARIANT: buildModel is contractually total — it returns a Result (ok|err) for ANY structurally-shaped
// model and must NEVER throw, overflow the stack (RangeError), hang, or OOM. An uncaught throw here is a
// robustness bug (a denial-of-service vector at model load). Jazzer reports any of these as a crash.
import { FuzzedDataProvider } from '@jazzer.js/core';
import { buildModel } from '../engine.mjs';

function grammar(fdp, depth) {
  if (depth <= 0 || fdp.remainingBytes < 1) return { this: {} };
  switch (fdp.consumeIntegralInRange(0, 6)) {
    case 0:
    case 1:
      return { this: {} };
    case 2:
      return { computedUserset: { relation: 'r0' } };
    case 3:
      return { union: { child: [grammar(fdp, depth - 1), grammar(fdp, depth - 1)] } };
    case 4:
      return { intersection: { child: [grammar(fdp, depth - 1), grammar(fdp, depth - 1)] } };
    case 5:
      return { difference: { base: grammar(fdp, depth - 1), subtract: grammar(fdp, depth - 1) } };
    default:
      return {
        tupleToUserset: { tupleset: { relation: 'r0' }, computedUserset: { relation: 'r0' } },
      };
  }
}

/** Build a depth-N nesting ITERATIVELY (no harness recursion, so only buildModel's recursion is under test). */
function deepNest(depth) {
  let node = { this: {} };
  for (let i = 0; i < depth; i++) node = { union: { child: [node, { this: {} }] } };
  return node;
}

export function fuzz(data) {
  const fdp = new FuzzedDataProvider(data);
  const rewrite = fdp.consumeBoolean()
    ? grammar(fdp, 14)
    : deepNest(fdp.consumeIntegralInRange(0, 100000));
  const model = {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      {
        type: 'doc',
        relations: { r0: { this: {} }, x: rewrite },
        metadata: {
          relations: {
            r0: { directly_related_user_types: [{ type: 'user' }] },
            x: { directly_related_user_types: [{ type: 'user' }] },
          },
        },
      },
    ],
  };
  buildModel(model);
}
