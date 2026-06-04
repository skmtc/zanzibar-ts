// Bounded-exhaustive (small-scope) testing (CHECKLIST §8.3). Where the property lanes SAMPLE the space,
// this ENUMERATES it: every model up to N relations × every tuple-set up to K tuples × every query, and
// asserts `ours == reference` over the WHOLE bounded space. Under the small-scope hypothesis (most bugs
// manifest in a tiny instance) a clean sweep is a near-proof of agreement for that scope — and it is
// deterministic, not seeded, so a regression can't slip through on a lucky seed.
//
// `core → conformance` import IN A TEST (reference + the deterministic model builder) — allowed; the
// honest-oracle boundary forbids the engine RUNTIME from importing conformance, not the test suite.
// Offline, no Docker; sized to run in the fast lane (`deno task test`). The default scope keeps the
// sweep well under a second; a wider scope is available via `EXHAUSTIVE=1` (heavy lane) — read through a
// permission QUERY so the fast lane needs no `--allow-env`.

import { assert, assertEquals } from '@std/assert';
import {
  buildModel as buildOpsModel,
  type Op,
  OPS,
  TTU_MODEL,
} from '@zts/conformance/generate/arbitraries';
import {
  buildReferenceModel,
  check as referenceCheck,
  listObjects as referenceListObjects,
} from '@zts/conformance/reference/evaluate';
import { ReferenceStore } from '@zts/conformance/reference/store';
import type { OpenFgaJsonModel } from '@zts/model/openfga-model';
import { buildModel } from '@/model/build.ts';
import { createEngine, type Engine } from '@/engine.ts';

interface Tup {
  readonly object: string;
  readonly relation: string;
  readonly user: string;
}

interface Scope {
  readonly maxRelations: number;
  readonly users: readonly string[];
  readonly maxTuples: number;
}

const FAST: Scope = { maxRelations: 3, users: ['user:u0', 'user:u1'], maxTuples: 4 };
const FULL: Scope = { maxRelations: 3, users: ['user:u0', 'user:u1', 'user:u2'], maxTuples: 6 };

// Read EXHAUSTIVE without forcing `--allow-env` on the fast lane: query the permission first.
async function exhaustiveScope(): Promise<Scope> {
  const perm = await Deno.permissions.query({ name: 'env', variable: 'EXHAUSTIVE' });
  if (perm.state === 'granted' && Deno.env.get('EXHAUSTIVE') === '1') return FULL;
  return FAST;
}

const scope = await exhaustiveScope();

// --- enumeration helpers ------------------------------------------------------------------------

/** All op-sequences of length 1..maxLen over the operator set (base-`OPS.length` counting). */
function* opSequences(maxLen: number): Generator<Op[]> {
  const base = OPS.length;
  for (let len = 1; len <= maxLen; len++) {
    const total = base ** len;
    for (let i = 0; i < total; i++) {
      const seq: Op[] = [];
      let x = i;
      for (let p = 0; p < len; p++) {
        seq.push(OPS[x % base]);
        x = Math.floor(x / base);
      }
      yield seq;
    }
  }
}

/** Every subset of `items` with size ≤ maxSize (powerset, capped). `items.length` stays ≤ ~8. */
function* subsetsUpTo<T>(items: readonly T[], maxSize: number): Generator<T[]> {
  const n = items.length;
  for (let mask = 0; mask < (1 << n); mask++) {
    let bits = 0;
    for (let b = 0; b < n; b++) if (mask & (1 << b)) bits++;
    if (bits > maxSize) continue;
    const subset: T[] = [];
    for (let b = 0; b < n; b++) if (mask & (1 << b)) subset.push(items[b]);
    yield subset;
  }
}

const writeOf = (t: Tup) => ({ object: t.object, relation: t.relation, subject: t.user });

async function engineFor(model: OpenFgaJsonModel, tuples: readonly Tup[]): Promise<Engine> {
  const built = buildModel(model);
  assert(built.ok, built.ok ? '' : built.error.message);
  const engine = createEngine(built.value);
  await engine.write(tuples.map(writeOf));
  return engine;
}

function referenceFor(model: OpenFgaJsonModel, tuples: readonly Tup[]) {
  const refModel = buildReferenceModel(model);
  const store = new ReferenceStore();
  for (const t of tuples) store.write({ object: t.object, relation: t.relation, user: t.user });
  return { model: refModel, store };
}

// --- distinct C1–C8 models (dedup identical models the builder's fallbacks produce) --------------

interface BuiltCase {
  readonly model: OpenFgaJsonModel;
  readonly assignable: readonly string[];
  readonly all: readonly string[];
}

function distinctModels(maxRelations: number): readonly BuiltCase[] {
  const seen = new Map<string, BuiltCase>();
  for (const ops of opSequences(maxRelations)) {
    const b = buildOpsModel(ops);
    const key = JSON.stringify(b.model);
    if (!seen.has(key)) seen.set(key, { model: b.model, assignable: b.assignable, all: b.all });
  }
  return [...seen.values()];
}

// --- compute the exact bounded-space size up front (goes into the test name) ---------------------

const C18_MODELS = distinctModels(scope.maxRelations);

function tupleSpace(c: BuiltCase): { possible: Tup[]; sets: number } {
  const possible: Tup[] = [];
  for (const relation of c.assignable) {
    for (const user of scope.users) possible.push({ object: 'document:1', relation, user });
  }
  let sets = 0;
  for (const _ of subsetsUpTo(possible, scope.maxTuples)) sets++;
  return { possible, sets };
}

const C18_SPACE = C18_MODELS.reduce((acc, c) => {
  const { sets } = tupleSpace(c);
  const queries = c.all.length * scope.users.length; // check + listObjects share this count
  return acc + sets * queries * 2;
}, 0);

// --- Tier 1: C1–C8 exhaustive sweep -------------------------------------------------------------

Deno.test(
  `exhaustive C1–C8: ours == reference over ${C18_MODELS.length} models × tuple-sets ≤${scope.maxTuples} (${C18_SPACE} decisions, scope=${
    scope === FULL ? 'FULL' : 'FAST'
  })`,
  async () => {
    for (const c of C18_MODELS) {
      const { possible } = tupleSpace(c);
      for (const tuples of subsetsUpTo(possible, scope.maxTuples)) {
        const engine = await engineFor(c.model, tuples);
        const ref = referenceFor(c.model, tuples);
        for (const relation of c.all) {
          for (const user of scope.users) {
            const ours = await engine.check({ object: 'document:1', relation, subject: user });
            assert(ours.ok, `engine check errored ${relation}@${user}`);
            const refResult = referenceCheck(ref, {
              object: 'document:1',
              relation,
              subject: user,
            });
            assertEquals(
              ours.value,
              refResult,
              `check ${relation}@${user} | model=${JSON.stringify(c.model)} tuples=${
                JSON.stringify(tuples)
              }`,
            );

            const ourLo = await engine.listObjects({ subject: user, type: 'document', relation });
            assert(ourLo.ok);
            const refLo = referenceListObjects(ref, { subject: user, type: 'document', relation });
            assertEquals(
              [...ourLo.value],
              [...refLo],
              `listObjects ${relation}@${user} | model=${JSON.stringify(c.model)} tuples=${
                JSON.stringify(tuples)
              }`,
            );
          }
        }
      }
    }
  },
);

// --- Tier 2: TTU arrow exhaustive sweep ---------------------------------------------------------
// The fixed document→folder model (C9–C11). Tiny universe with TWO folders so a doc can have MULTIPLE
// parents (exercises the arrow's "any parent grants" OR) alongside the direct-viewer blend.

const TTU_FOLDERS = ['folder:f0', 'folder:f1'];
const TTU_DOCS = ['document:d0'];

function ttuPossibleTuples(users: readonly string[]): Tup[] {
  const possible: Tup[] = [];
  for (const folder of TTU_FOLDERS) {
    for (const user of users) possible.push({ object: folder, relation: 'viewer', user });
  }
  for (const doc of TTU_DOCS) {
    for (const folder of TTU_FOLDERS) {
      possible.push({ object: doc, relation: 'parent', user: folder });
    }
    for (const user of users) possible.push({ object: doc, relation: 'viewer', user });
  }
  return possible;
}

const TTU_POSSIBLE = ttuPossibleTuples(scope.users);
const TTU_SETS = (() => {
  let n = 0;
  for (const _ of subsetsUpTo(TTU_POSSIBLE, scope.maxTuples)) n++;
  return n;
})();

Deno.test(
  `exhaustive TTU (C9–C11): ours == reference over ${TTU_SETS} tuple-sets ≤${scope.maxTuples} (${TTU_FOLDERS.length} folders × ${TTU_DOCS.length} doc)`,
  async () => {
    for (const tuples of subsetsUpTo(TTU_POSSIBLE, scope.maxTuples)) {
      const engine = await engineFor(TTU_MODEL, tuples);
      const ref = referenceFor(TTU_MODEL, tuples);
      for (const doc of TTU_DOCS) {
        for (const user of scope.users) {
          const ours = await engine.check({ object: doc, relation: 'viewer', subject: user });
          assert(ours.ok, `engine check errored ${doc}#viewer@${user}`);
          const refResult = referenceCheck(ref, { object: doc, relation: 'viewer', subject: user });
          assertEquals(
            ours.value,
            refResult,
            `check ${doc}#viewer@${user} | tuples=${JSON.stringify(tuples)}`,
          );
        }
      }
      for (const user of scope.users) {
        const ourLo = await engine.listObjects({
          subject: user,
          type: 'document',
          relation: 'viewer',
        });
        assert(ourLo.ok);
        const refLo = referenceListObjects(ref, {
          subject: user,
          type: 'document',
          relation: 'viewer',
        });
        assertEquals(
          [...ourLo.value],
          [...refLo],
          `listObjects viewer@${user} | tuples=${JSON.stringify(tuples)}`,
        );
      }
    }
  },
);
