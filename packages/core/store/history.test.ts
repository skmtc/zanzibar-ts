// Stateful / model-based testing (CHECKLIST §8.5). The property lanes fuzz a model + a FIXED tuple-set;
// this fuzzes INTERLEAVED write/delete/check/listObjects HISTORIES — the order and timing of mutations —
// against a shadow oracle (a plain tuple Set fed to the brute-force reference). After every observation
// the engine must equal the reference recomputed from the current shadow set, so a store bug (a stale
// index, a delete that doesn't fully retract, write/delete ordering) shows up as a divergence on some
// command sequence; fast-check then shrinks it to a minimal failing history.
//
// `core → conformance` import IN A TEST (reference + parser) — allowed; the honest-oracle boundary
// forbids the engine RUNTIME from importing conformance, not the test suite. Offline; fast lane.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import type { OpenFgaJsonModel, Tuple } from '@zanzibar-ts/conformance/ir/types';
import {
  buildReferenceModel,
  check as referenceCheck,
  listObjects as referenceListObjects,
} from '@zanzibar-ts/conformance/reference/evaluate';
import { ReferenceStore } from '@zanzibar-ts/conformance/reference/store';
import { parseObjectRef, parseSubject } from '#tuple/tuple.ts';
import type { Tuple as CoreTuple } from '#tuple/types.ts';
import { MemoryStore } from '#store/memory.ts';
import { assertStoreCoherent } from '#store/invariants.ts';
import { buildModel } from '#model/build.ts';
import { createEngine, type Engine } from '#engine.ts';

// A model rich enough that write/delete interactions matter: recursion (group), the arrow (parent),
// a blend (editor via group), and negation (banned), all feeding document.viewer.
const MODEL: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'group',
      relations: { member: { this: {} } },
      metadata: {
        relations: {
          member: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
        },
      },
    },
    {
      type: 'folder',
      relations: { viewer: { this: {} } },
      metadata: { relations: { viewer: { directly_related_user_types: [{ type: 'user' }] } } },
    },
    {
      type: 'document',
      relations: {
        parent: { this: {} },
        editor: { this: {} },
        banned: { this: {} },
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
          parent: { directly_related_user_types: [{ type: 'folder' }] },
          editor: {
            directly_related_user_types: [{ type: 'user' }, { type: 'group', relation: 'member' }],
          },
          banned: { directly_related_user_types: [{ type: 'user' }] },
          viewer: { directly_related_user_types: [{ type: 'user' }] },
        },
      },
    },
  ],
};

const USERS = ['user:u0', 'user:u1', 'user:u2'];

// The pool of writable/deletable tuples — deletes target this same pool so they can hit live tuples.
const TUPLE_POOL: readonly Tuple[] = [
  ...USERS.map((u) => ({ object: 'group:g0', relation: 'member', user: u })),
  { object: 'group:g1', relation: 'member', user: 'group:g0#member' }, // nested group
  ...USERS.flatMap((u) =>
    ['folder:f0', 'folder:f1'].map((f) => ({ object: f, relation: 'viewer', user: u })),
  ),
  ...['document:1', 'document:2'].flatMap((d) =>
    ['folder:f0', 'folder:f1'].map((f) => ({ object: d, relation: 'parent', user: f })),
  ),
  ...['document:1', 'document:2'].flatMap((d) =>
    [...USERS, 'group:g0#member', 'group:g1#member'].map((u) => ({
      object: d,
      relation: 'editor',
      user: u,
    })),
  ),
  ...['document:1', 'document:2'].flatMap((d) =>
    USERS.map((u) => ({ object: d, relation: 'banned', user: u })),
  ),
  ...['document:1', 'document:2'].flatMap((d) =>
    USERS.map((u) => ({ object: d, relation: 'viewer', user: u })),
  ),
];

// Valid (object, relation) query targets — kept valid so engine and reference never disagree on errors.
const CHECK_TARGETS: readonly { object: string; relation: string }[] = [
  { object: 'document:1', relation: 'viewer' },
  { object: 'document:2', relation: 'viewer' },
  { object: 'document:1', relation: 'editor' },
  { object: 'document:1', relation: 'banned' },
  { object: 'folder:f0', relation: 'viewer' },
  { object: 'group:g0', relation: 'member' },
  { object: 'group:g1', relation: 'member' },
];
const LIST_TARGETS: readonly { type: string; relation: string }[] = [
  { type: 'document', relation: 'viewer' },
  { type: 'document', relation: 'editor' },
  { type: 'folder', relation: 'viewer' },
  { type: 'group', relation: 'member' },
];

const key = (t: Tuple): string => `${t.object}#${t.relation}@${t.user}`;

interface ShadowModel {
  readonly tuples: Map<string, Tuple>;
}
interface RealSystem {
  readonly engine: Engine;
  readonly store: MemoryStore; // the engine's store, held so §9.1 can assert index coherence mid-history
}

/** Shadow tuple (string fields) → the engine's structured form, for the §9.1 coherence check. */
function toCoreTuple(t: Tuple): CoreTuple {
  const object = parseObjectRef(t.object);
  const subject = parseSubject(t.user);
  if (!object.ok || !subject.ok) throw new Error(`unparseable shadow tuple ${key(t)}`);
  return { object: object.value, relation: t.relation, subject: subject.value };
}

const REF_MODEL = buildReferenceModel(MODEL);

function referenceFrom(tuples: Iterable<Tuple>) {
  const store = new ReferenceStore();
  for (const t of tuples) store.write(t);
  return { model: REF_MODEL, store };
}

class WriteCommand implements fc.AsyncCommand<ShadowModel, RealSystem> {
  constructor(private readonly tuple: Tuple) {}
  check(): boolean {
    return true;
  }
  async run(m: ShadowModel, r: RealSystem): Promise<void> {
    await r.engine.write([
      {
        object: this.tuple.object,
        relation: this.tuple.relation,
        subject: this.tuple.user,
      },
    ]);
    m.tuples.set(key(this.tuple), this.tuple);
  }
  toString(): string {
    return `Write(${key(this.tuple)})`;
  }
}

class DeleteCommand implements fc.AsyncCommand<ShadowModel, RealSystem> {
  constructor(private readonly tuple: Tuple) {}
  check(): boolean {
    return true;
  }
  async run(m: ShadowModel, r: RealSystem): Promise<void> {
    await r.engine.delete([
      {
        object: this.tuple.object,
        relation: this.tuple.relation,
        subject: this.tuple.user,
      },
    ]);
    m.tuples.delete(key(this.tuple));
  }
  toString(): string {
    return `Delete(${key(this.tuple)})`;
  }
}

class CheckCommand implements fc.AsyncCommand<ShadowModel, RealSystem> {
  constructor(
    private readonly object: string,
    private readonly relation: string,
    private readonly user: string,
  ) {}
  check(): boolean {
    return true;
  }
  async run(m: ShadowModel, r: RealSystem): Promise<void> {
    const ours = await r.engine.check({
      object: this.object,
      relation: this.relation,
      subject: this.user,
    });
    assert(ours.ok, `engine check errored on ${this.object}#${this.relation}@${this.user}`);
    const ref = referenceCheck(referenceFrom(m.tuples.values()), {
      object: this.object,
      relation: this.relation,
      subject: this.user,
    });
    assertEquals(ours.value, ref, `check ${this.object}#${this.relation}@${this.user}`);
  }
  toString(): string {
    return `Check(${this.object}#${this.relation}@${this.user})`;
  }
}

class ListObjectsCommand implements fc.AsyncCommand<ShadowModel, RealSystem> {
  constructor(
    private readonly type: string,
    private readonly relation: string,
    private readonly user: string,
  ) {}
  check(): boolean {
    return true;
  }
  async run(m: ShadowModel, r: RealSystem): Promise<void> {
    const ours = await r.engine.listObjects({
      subject: this.user,
      type: this.type,
      relation: this.relation,
    });
    assert(ours.ok, `engine listObjects errored on ${this.type}#${this.relation}@${this.user}`);
    const ref = referenceListObjects(referenceFrom(m.tuples.values()), {
      subject: this.user,
      type: this.type,
      relation: this.relation,
    });
    assertEquals(
      [...ours.value],
      [...ref],
      `listObjects ${this.type}#${this.relation}@${this.user}`,
    );
  }
  toString(): string {
    return `ListObjects(${this.type}#${this.relation}@${this.user})`;
  }
}

// §9.1: after any point in the history, the store's forward/reverse/object indexes must stay coherent
// with the live tuple set — even though the evaluator never reads the reverse index, so a stale one would
// otherwise be invisible until a reverse-index listObjects (§9.4) lands.
class InvariantCommand implements fc.AsyncCommand<ShadowModel, RealSystem> {
  check(): boolean {
    return true;
  }
  async run(m: ShadowModel, r: RealSystem): Promise<void> {
    await assertStoreCoherent(r.store, [...m.tuples.values()].map(toCoreTuple));
  }
  toString(): string {
    return 'StoreInvariant';
  }
}

const commandArb = fc.commands<ShadowModel, RealSystem, false>(
  [
    fc.constantFrom(...TUPLE_POOL).map((t) => new WriteCommand(t)),
    fc.constantFrom(...TUPLE_POOL).map((t) => new DeleteCommand(t)),
    fc.constant(new InvariantCommand()),
    fc
      .record({
        target: fc.constantFrom(...CHECK_TARGETS),
        user: fc.constantFrom(...USERS, 'group:g0#member'),
      })
      .map(({ target, user }) => new CheckCommand(target.object, target.relation, user)),
    fc
      .record({ target: fc.constantFrom(...LIST_TARGETS), user: fc.constantFrom(...USERS) })
      .map(({ target, user }) => new ListObjectsCommand(target.type, target.relation, user)),
  ],
  { maxCommands: 40 },
);

test('stateful: engine == reference over random write/delete/check/listObjects histories', async () => {
  await fc.assert(
    fc.asyncProperty(commandArb, async (cmds) => {
      const built = buildModel(MODEL);
      assert(built.ok, built.ok ? '' : built.error.message);
      await fc.asyncModelRun(() => {
        const store = new MemoryStore();
        return {
          model: { tuples: new Map<string, Tuple>() },
          real: { engine: createEngine(built.value, { store }), store },
        };
      }, cmds);
    }),
    { numRuns: 500 },
  );
});
