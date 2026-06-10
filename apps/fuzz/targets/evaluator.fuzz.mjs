// §9.20 — coverage-guided fuzzing of the EVALUATOR. A fixed rich model (recursion via nested groups, the
// arrow, a difference-of-union with negation — the regions where 9.3a/9.18 bugs lived) with buffer-driven
// tuples + queries over a small universe. Contract: `check`/`listObjects` return an Outcome and TERMINATE for
// any tuple set + query — never an uncaught throw (a RangeError stack-overflow escapes the internal Result
// wrapper), hang (libFuzzer timeout), or OOM. Cyclic group DATA, wildcards, and userset subjects are all in
// the alphabet, so the cycle-fence + depth-cap are exercised under adversarial, coverage-guided data.
import { FuzzedDataProvider } from '@jazzer.js/core';
import { buildModel, createEngine } from '../engine.mjs';

const MODEL = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: {
        relations: {
          member: {
            directly_related_user_types: [
              { type: 'user' },
              { type: 'user', wildcard: {} },
              {
                type: 'group',
                relation: 'member',
              },
            ],
          },
        },
      },
    },
    {
      type: 'folder',
      relations: { viewer: { this: {} } },
      metadata: {
        relations: {
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        banned: { this: {} },
        editor: { union: { child: [{ this: {} }, { computedUserset: { relation: 'owner' } }] } },
        owner: { this: {} },
        viewer: {
          difference: {
            base: {
              union: {
                child: [
                  { this: {} },
                  { computedUserset: { relation: 'editor' } },
                  {
                    tupleToUserset: {
                      tupleset: { relation: 'parent' },
                      computedUserset: { relation: 'viewer' },
                    },
                  },
                ],
              },
            },
            subtract: { computedUserset: { relation: 'banned' } },
          },
        },
      },
      metadata: {
        relations: {
          parent: { directly_related_user_types: [{ type: 'document' }, { type: 'folder' }] },
          banned: { directly_related_user_types: [{ type: 'user' }] },
          owner: { directly_related_user_types: [{ type: 'user' }] },
          editor: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
  ],
};

const built = buildModel(MODEL);
if (!built.ok) throw new Error(`fixture model failed to build: ${JSON.stringify(built.error)}`);
const MODEL_IR = built.value;

const OBJECTS = ['group:g0', 'group:g1', 'folder:f0', 'document:d0', 'document:d1'];
const RELATIONS = ['member', 'viewer', 'parent', 'owner', 'editor', 'banned'];
const SUBJECTS = [
  'user:u0',
  'user:u1',
  'user:*',
  'group:g0#member',
  'group:g1#member',
  'folder:f0',
  'document:d0',
];

const pick = (fdp, arr) => arr[fdp.consumeIntegralInRange(0, arr.length - 1)];

function assertOutcome(r, who) {
  if (typeof r !== 'object' || r === null || !('ok' in r)) {
    throw new Error(`${who} returned a non-Outcome`);
  }
}

export async function fuzz(data) {
  const fdp = new FuzzedDataProvider(data);
  const engine = createEngine(MODEL_IR);
  const n = fdp.consumeIntegralInRange(0, 24);
  const tuples = [];
  for (let i = 0; i < n; i++) {
    tuples.push({
      object: pick(fdp, OBJECTS),
      relation: pick(fdp, RELATIONS),
      subject: pick(fdp, SUBJECTS),
    });
  }
  // A type-invalid write may throw (write isn't the target); swallow that and keep fuzzing the evaluator.
  try {
    await engine.write(tuples);
  } catch {
    /* write-time rejection is out of scope for this target */
  }

  assertOutcome(
    await engine.check({
      object: pick(fdp, OBJECTS),
      relation: pick(fdp, RELATIONS),
      subject: pick(fdp, SUBJECTS),
    }),
    'check',
  );
  assertOutcome(
    await engine.listObjects({
      type: 'document',
      relation: pick(fdp, RELATIONS),
      subject: pick(fdp, SUBJECTS),
    }),
    'listObjects',
  );
}
