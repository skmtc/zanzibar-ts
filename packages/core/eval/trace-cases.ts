// §9.8 trace-snapshot cases (docs/08 §4.6). Shared by the snapshot test and the golden baker so both run
// the SAME canonical (model, tuples, query) set. A `TraceSnapshot` is the answer + memo stats + the ordered
// resolution path — the path is the B6 signal ("right answer, wrong path").

import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import type { TupleInput } from '#engine.ts';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';
import { CollectingTracer, type TraceStats } from '#eval/trace.ts';

type Meta = { directly_related_user_types: readonly { type: string }[] };
const userOnly: Meta = { directly_related_user_types: [{ type: 'user' }] };

export interface TraceCase {
  readonly name: string;
  readonly model: OpenFgaJsonModel;
  readonly tuples: readonly TupleInput[];
  readonly query: { object: string; relation: string; subject: string };
}

export interface TraceSnapshot {
  readonly result: boolean;
  readonly stats: TraceStats;
  readonly path: readonly string[];
}

function document(
  relations: NonNullable<OpenFgaJsonModel['type_definitions'][number]['relations']>,
  meta: Record<string, Meta>,
): OpenFgaJsonModel {
  return {
    schema_version: '1.1',
    type_definitions: [
      { type: 'user' },
      { type: 'document', relations, metadata: { relations: meta } },
    ],
  };
}

export const CASES: readonly TraceCase[] = [
  {
    name: 'C6 union: viewer = this OR editor',
    model: document(
      {
        editor: { this: {} },
        viewer: { union: { child: [{ this: {} }, { computedUserset: { relation: 'editor' } }] } },
      },
      { editor: userOnly, viewer: userOnly },
    ),
    tuples: [{ object: 'document:d', relation: 'editor', subject: 'user:x' }],
    query: { object: 'document:d', relation: 'viewer', subject: 'user:x' },
  },
  {
    name: 'C8 exclusion: viewer = editor AND NOT banned',
    model: document(
      {
        editor: { this: {} },
        banned: { this: {} },
        viewer: {
          difference: {
            base: { computedUserset: { relation: 'editor' } },
            subtract: { computedUserset: { relation: 'banned' } },
          },
        },
      },
      { editor: userOnly, banned: userOnly }, // viewer is purely computed ⇒ no assignable types
    ),
    tuples: [
      { object: 'document:d', relation: 'editor', subject: 'user:x' },
      { object: 'document:d', relation: 'banned', subject: 'user:x' },
    ],
    query: { object: 'document:d', relation: 'viewer', subject: 'user:x' },
  },
  {
    name: 'diamond: shared sub-node resolved once then memo-hit',
    model: document(
      {
        r0: { this: {} },
        a: { computedUserset: { relation: 'r0' } },
        b: { computedUserset: { relation: 'r0' } },
        // intersection evaluates BOTH children (no short-circuit when the first is true), so the second
        // reference to r0 is a memo-hit — the path that proves the secret weapon fires.
        top: {
          intersection: {
            child: [{ computedUserset: { relation: 'a' } }, { computedUserset: { relation: 'b' } }],
          },
        },
      },
      { r0: userOnly },
    ),
    tuples: [{ object: 'document:d', relation: 'r0', subject: 'user:x' }],
    query: { object: 'document:d', relation: 'top', subject: 'user:x' },
  },
];

/** Run a case and capture its answer + memo stats + ordered resolution path. */
export async function computeTrace(c: TraceCase): Promise<TraceSnapshot> {
  const built = buildModel(c.model);
  if (!built.ok) throw new Error(`${c.name}: ${built.error.message}`);
  const tracer = new CollectingTracer();
  const engine = createEngine(built.value, { tracer });
  await engine.write(c.tuples);
  const r = await engine.check(c.query);
  if (!r.ok) throw new Error(`${c.name}: check errored (${r.error})`);
  const path = tracer.events.map(
    (e) => `${e.object}#${e.relation}@${e.subject} d${e.depth} ${e.kind}=${e.result}`,
  );
  return { result: r.value, stats: tracer.stats, path };
}
