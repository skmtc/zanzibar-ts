// Metamorphic / oracle-free properties (CHECKLIST §8.1). These invariants must hold WITHOUT any
// oracle — they relate an engine's own operations to each other, so they catch bugs even where the
// reference and OpenFGA *agree but are both wrong*, and they don't lean on the reference being right
// (the residual risk RESUME.md calls gap #3). Each invariant is asserted over BOTH the engine ("ours")
// and the brute-force reference: any internally-inconsistent answer fails here, so the lane hardens the
// reference too (closing gap #3 directly) without needing a second engine to compare against.
//
// This is a `core → conformance` import IN A TEST (the reference + the input generators) — allowed; the
// honest-oracle boundary forbids the engine *runtime* from importing conformance, not the test suite.
// It lives in `core/` rather than the CHECKLIST's suggested `conformance/properties/` BECAUSE it must
// import `@zanzibar-ts/core` to exercise the engine, which the boundary grep (scripts/check-boundary.ts) forbids
// anywhere under `conformance/`. Offline, no Docker — wired into the fast lane.

import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import fc from 'fast-check';
import { match } from 'ts-pattern';
import { arbScenario, arbTtuScenario, USERS } from '@zanzibar-ts/conformance/generate/arbitraries';
import {
  buildReferenceModel,
  check as referenceCheck,
  expand as referenceExpand,
  listObjects as referenceListObjects,
} from '@zanzibar-ts/conformance/reference/evaluate';
import { ReferenceStore } from '@zanzibar-ts/conformance/reference/store';
import { canonicalizeExpandTree } from '@zanzibar-ts/conformance/normalize/expand';
import type { ExpandTree } from '@zanzibar-ts/model/expand-tree';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import { buildModel } from '#model/build.ts';
import { createEngine } from '#engine.ts';

const SEEDS = 1000;

// --- a uniform view over either engine, so every invariant runs against both --------------------

interface Tup {
  readonly object: string;
  readonly relation: string;
  readonly user: string;
}

/** The slice of an authorization engine the metamorphic invariants exercise. */
interface Subject {
  check(object: string, relation: string, user: string): Promise<boolean>;
  listObjects(type: string, relation: string, user: string): Promise<readonly string[]>;
  expand(object: string, relation: string): Promise<ExpandTree>;
}

type SubjectFactory = (model: OpenFgaJsonModel, tuples: readonly Tup[]) => Promise<Subject>;

const engineSubject: SubjectFactory = async (model, tuples) => {
  const built = buildModel(model);
  if (!built.ok) throw new Error(built.error.message);
  const engine = createEngine(built.value);
  await engine.write(
    tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })),
  );
  return {
    check: async (object, relation, user) => {
      const r = await engine.check({ object, relation, subject: user });
      if (!r.ok) throw new Error(`engine check ${object}#${relation}@${user}: ${r.error}`);
      return r.value;
    },
    listObjects: async (type, relation, user) => {
      const r = await engine.listObjects({ subject: user, type, relation });
      if (!r.ok) throw new Error(`engine listObjects ${type}#${relation}@${user}: ${r.error}`);
      return r.value;
    },
    expand: async (object, relation) => {
      const r = await engine.expand({ object, relation });
      if (!r.ok) throw new Error(`engine expand ${object}#${relation}: ${r.error}`);
      return r.value;
    },
  };
};

const referenceSubject: SubjectFactory = (model, tuples) => {
  const refModel = buildReferenceModel(model);
  const store = new ReferenceStore();
  for (const t of tuples) store.write({ object: t.object, relation: t.relation, user: t.user });
  const ctx = { model: refModel, store };
  return Promise.resolve({
    check: (object, relation, user) =>
      Promise.resolve(referenceCheck(ctx, { object, relation, subject: user })),
    listObjects: (type, relation, user) =>
      Promise.resolve(referenceListObjects(ctx, { subject: user, type, relation })),
    expand: (object, relation) => Promise.resolve(referenceExpand(ctx, { object, relation })),
  });
};

const FACTORIES: readonly { readonly name: string; readonly make: SubjectFactory }[] = [
  { name: 'engine', make: engineSubject },
  { name: 'reference', make: referenceSubject },
];

// --- helpers ------------------------------------------------------------------------------------

function documentRelations(model: OpenFgaJsonModel): readonly string[] {
  const def = model.type_definitions.find((d) => d.type === 'document');
  return Object.keys(def?.relations ?? {});
}

/** Objects of `type` that appear in the tuples — the candidate set listObjects scans (docs/05 §2). */
function objectsOfType(tuples: readonly Tup[], type: string): readonly string[] {
  return [...new Set(tuples.filter((t) => t.object.startsWith(`${type}:`)).map((t) => t.object))];
}

function hasExclusion(model: OpenFgaJsonModel): boolean {
  const seen = JSON.stringify(model);
  return seen.includes('"difference"');
}

function union(sets: readonly ReadonlySet<string>[]): Set<string> {
  const out = new Set<string>();
  for (const s of sets) for (const x of s) out.add(x);
  return out;
}

function intersection(sets: readonly ReadonlySet<string>[]): Set<string> {
  if (sets.length === 0) return new Set();
  const [first, ...rest] = sets;
  const out = new Set<string>();
  for (const x of first) if (rest.every((s) => s.has(x))) out.add(x);
  return out;
}

function difference(base: ReadonlySet<string>, subtract: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const x of base) if (!subtract.has(x)) out.add(x);
  return out;
}

/** Recursively resolve a SHALLOW expand tree into the subject set it admits — using `expand` ONLY (no
 * `check`), so comparing it to `check` is a genuine cross-operation metamorphic test. C1–C8 only: the
 * generated models are acyclic-by-construction (computed pointers strictly decrease the relation
 * index), so recursion terminates; the depth cap is a backstop that would surface a generator bug. */
async function resolveExpandSet(
  subject: Subject,
  object: string,
  relation: string,
  depth = 0,
): Promise<Set<string>> {
  if (depth > 32) throw new Error(`expand recursion too deep at ${object}#${relation}`);
  const tree = await subject.expand(object, relation);
  return flatten(subject, tree, depth);
}

async function flatten(subject: Subject, tree: ExpandTree, depth: number): Promise<Set<string>> {
  return await match(tree)
    .with({ kind: 'leaf-users' }, (t) => Promise.resolve(new Set<string>(t.users)))
    .with({ kind: 'leaf-computed' }, (t) => {
      const hash = t.userset.indexOf('#');
      const object = t.userset.slice(0, hash);
      const relation = t.userset.slice(hash + 1);
      return resolveExpandSet(subject, object, relation, depth + 1);
    })
    .with({ kind: 'union' }, async (t) => {
      const sets = await Promise.all(t.children.map((c) => flatten(subject, c, depth + 1)));
      return union(sets);
    })
    .with({ kind: 'intersection' }, async (t) => {
      const sets = await Promise.all(t.children.map((c) => flatten(subject, c, depth + 1)));
      return intersection(sets);
    })
    .with({ kind: 'exclusion' }, async (t) => {
      const base = await flatten(subject, t.base, depth + 1);
      const subtract = await flatten(subject, t.subtract, depth + 1);
      return difference(base, subtract);
    })
    .with({ kind: 'leaf-ttu' }, () => {
      throw new Error('TTU leaf unexpected in a C1–C8 expand-set resolution');
    })
    .exhaustive();
}

/** A total, order-independent observation of a subject — equal fingerprints ⇒ indistinguishable. */
async function fingerprint(
  subject: Subject,
  type: string,
  relations: readonly string[],
  candidates: readonly string[],
): Promise<string> {
  const parts: string[] = [];
  for (const relation of relations) {
    for (const user of USERS) {
      for (const object of candidates) {
        parts.push(
          `c:${object}#${relation}@${user}=${await subject.check(object, relation, user)}`,
        );
      }
      const lo = await subject.listObjects(type, relation, user);
      parts.push(`l:${relation}@${user}=${[...lo].join(',')}`);
    }
    for (const object of candidates) {
      const tree = canonicalizeExpandTree(await subject.expand(object, relation));
      parts.push(`e:${object}#${relation}=${JSON.stringify(tree)}`);
    }
  }
  return parts.join('|');
}

// --- 8.1 invariants over arbScenario (C1–C8) ----------------------------------------------------

test('metamorphic: listObjects ≡ { o : check(o) } (definitional, C1–C8, both engines)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      const candidates = objectsOfType(scenario.tuples, 'document');
      const relations = documentRelations(scenario.model);
      for (const { name, make } of FACTORIES) {
        const subject = await make(scenario.model, scenario.tuples);
        for (const relation of relations) {
          for (const user of USERS) {
            const lo = new Set(await subject.listObjects('document', relation, user));
            for (const object of candidates) {
              const chk = await subject.check(object, relation, user);
              assertEquals(lo.has(object), chk, `[${name}] ${object}#${relation}@${user}`);
            }
            for (const object of lo) {
              assert(
                candidates.includes(object),
                `[${name}] listObjects returned non-candidate ${object}`,
              );
            }
          }
        }
      }
    }),
    { numRuns: SEEDS },
  );
});

test('metamorphic: expand-flatten ≡ check-set (C1–C8, both engines)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      const candidates = objectsOfType(scenario.tuples, 'document');
      const relations = documentRelations(scenario.model);
      for (const { name, make } of FACTORIES) {
        const subject = await make(scenario.model, scenario.tuples);
        for (const object of candidates) {
          for (const relation of relations) {
            const admitted = await resolveExpandSet(subject, object, relation);
            for (const user of USERS) {
              const chk = await subject.check(object, relation, user);
              assertEquals(
                admitted.has(user),
                chk,
                `[${name}] expand-set ${object}#${relation}@${user}`,
              );
            }
          }
        }
      }
    }),
    { numRuns: SEEDS },
  );
});

test('metamorphic: write order is irrelevant (permutation invariance, C1–C8, both engines)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      const candidates = objectsOfType(scenario.tuples, 'document');
      const relations = documentRelations(scenario.model);
      const reversed = [...scenario.tuples].reverse();
      const sorted = [...scenario.tuples].sort((a, b) =>
        `${a.object}#${a.relation}@${a.user}`.localeCompare(`${b.object}#${b.relation}@${b.user}`),
      );
      for (const { name, make } of FACTORIES) {
        const base = await fingerprint(
          await make(scenario.model, scenario.tuples),
          'document',
          relations,
          candidates,
        );
        const rev = await fingerprint(
          await make(scenario.model, reversed),
          'document',
          relations,
          candidates,
        );
        const srt = await fingerprint(
          await make(scenario.model, sorted),
          'document',
          relations,
          candidates,
        );
        assertEquals(rev, base, `[${name}] reversed write order changed results`);
        assertEquals(srt, base, `[${name}] sorted write order changed results`);
      }
    }),
    { numRuns: SEEDS },
  );
});

test('metamorphic: writing a tuple twice ≡ once (idempotence, C1–C8, both engines)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      const candidates = objectsOfType(scenario.tuples, 'document');
      const relations = documentRelations(scenario.model);
      const doubled = [...scenario.tuples, ...scenario.tuples];
      for (const { name, make } of FACTORIES) {
        const once = await fingerprint(
          await make(scenario.model, scenario.tuples),
          'document',
          relations,
          candidates,
        );
        const twice = await fingerprint(
          await make(scenario.model, doubled),
          'document',
          relations,
          candidates,
        );
        assertEquals(twice, once, `[${name}] double-write differed from single-write`);
      }
    }),
    { numRuns: SEEDS },
  );
});

test('metamorphic: adding a tuple never flips a check true → false (monotonicity, exclusion-free, C1–C8)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      if (hasExclusion(scenario.model)) return; // monotonicity only holds without negation
      const candidates = objectsOfType(scenario.tuples, 'document');
      const relations = documentRelations(scenario.model);
      for (const { name, make } of FACTORIES) {
        let prevTrue = new Set<string>();
        for (let k = 0; k <= scenario.tuples.length; k++) {
          const subject = await make(scenario.model, scenario.tuples.slice(0, k));
          const nowTrue = new Set<string>();
          for (const relation of relations) {
            for (const user of USERS) {
              for (const object of candidates) {
                if (await subject.check(object, relation, user)) {
                  nowTrue.add(`${object}#${relation}@${user}`);
                }
              }
            }
          }
          for (const key of prevTrue) {
            assert(nowTrue.has(key), `[${name}] adding tuple #${k} flipped ${key} true → false`);
          }
          prevTrue = nowTrue;
        }
      }
    }),
    { numRuns: SEEDS },
  );
});

// --- 8.1 invariants over arbTtuScenario (C9–C11 arrow) ------------------------------------------
// The TTU model is fixed and exclusion-free, so monotonicity always applies. Only `viewer` is queried
// (its subjects are users); `parent` carries folder subjects and isn't a user-facing relation.

test('metamorphic: TTU listObjects ≡ { o : check(o) } (definitional, both engines)', async () => {
  await fc.assert(
    fc.asyncProperty(arbTtuScenario, async (scenario) => {
      const candidates = objectsOfType(scenario.tuples, 'document');
      for (const { name, make } of FACTORIES) {
        const subject = await make(scenario.model, scenario.tuples);
        for (const user of USERS) {
          const lo = new Set(await subject.listObjects('document', 'viewer', user));
          for (const object of candidates) {
            const chk = await subject.check(object, 'viewer', user);
            assertEquals(lo.has(object), chk, `[${name}] ${object}#viewer@${user}`);
          }
          for (const object of lo) {
            assert(
              candidates.includes(object),
              `[${name}] listObjects returned non-candidate ${object}`,
            );
          }
        }
      }
    }),
    { numRuns: SEEDS },
  );
});

test('metamorphic: TTU write order is irrelevant + double-write ≡ once (both engines)', async () => {
  await fc.assert(
    fc.asyncProperty(arbTtuScenario, async (scenario) => {
      const candidates = objectsOfType(scenario.tuples, 'document');
      const reversed = [...scenario.tuples].reverse();
      const doubled = [...scenario.tuples, ...scenario.tuples];
      for (const { name, make } of FACTORIES) {
        const base = await fingerprint(
          await make(scenario.model, scenario.tuples),
          'document',
          ['viewer'],
          candidates,
        );
        const rev = await fingerprint(
          await make(scenario.model, reversed),
          'document',
          ['viewer'],
          candidates,
        );
        const dbl = await fingerprint(
          await make(scenario.model, doubled),
          'document',
          ['viewer'],
          candidates,
        );
        assertEquals(rev, base, `[${name}] reversed write order changed TTU results`);
        assertEquals(dbl, base, `[${name}] double-write changed TTU results`);
      }
    }),
    { numRuns: SEEDS },
  );
});

test('metamorphic: TTU adding a tuple never flips a check true → false (monotonicity, both engines)', async () => {
  await fc.assert(
    fc.asyncProperty(arbTtuScenario, async (scenario) => {
      const candidates = objectsOfType(scenario.tuples, 'document');
      for (const { name, make } of FACTORIES) {
        let prevTrue = new Set<string>();
        for (let k = 0; k <= scenario.tuples.length; k++) {
          const subject = await make(scenario.model, scenario.tuples.slice(0, k));
          const nowTrue = new Set<string>();
          for (const user of USERS) {
            for (const object of candidates) {
              if (await subject.check(object, 'viewer', user)) {
                nowTrue.add(`${object}#viewer@${user}`);
              }
            }
          }
          for (const key of prevTrue) {
            assert(nowTrue.has(key), `[${name}] adding tuple #${k} flipped ${key} true → false`);
          }
          prevTrue = nowTrue;
        }
      }
    }),
    { numRuns: SEEDS },
  );
});

// --- 8.1 write+delete ≡ never (engine-only: the reference store has no delete) -------------------
// This is an engine store-mutation invariant. The reference store is append-only (no delete), so this
// one can't run on it — but the property is precisely about the engine's MemoryStore write/delete pair.

test('metamorphic: write(t) then delete(t) ≡ never writing t (engine MemoryStore)', async () => {
  await fc.assert(
    fc.asyncProperty(arbScenario, async (scenario) => {
      const built = buildModel(scenario.model);
      assert(built.ok, built.ok ? '' : built.error.message);
      const candidates = objectsOfType(scenario.tuples, 'document');
      if (candidates.length === 0) return; // no object to attach the extra tuple to
      const relations = documentRelations(scenario.model);

      // pick an extra tuple NOT already present (else delete would remove a real grant).
      const present = new Set(scenario.tuples.map((t) => `${t.object}#${t.relation}@${t.user}`));
      const extras = relations
        .flatMap((relation) => USERS.map((user) => ({ object: candidates[0], relation, user })))
        .filter((t) => !present.has(`${t.object}#${t.relation}@${t.user}`));
      if (extras.length === 0) return;
      const extra = extras[0];

      const writeOf = (t: Tup) => ({ object: t.object, relation: t.relation, subject: t.user });

      const baseline = createEngine(built.value);
      await baseline.write(scenario.tuples.map(writeOf));

      const built2 = buildModel(scenario.model);
      assert(built2.ok);
      const mutated = createEngine(built2.value);
      await mutated.write(scenario.tuples.map(writeOf));
      await mutated.write([writeOf(extra)]);
      await mutated.delete([writeOf(extra)]);

      for (const relation of relations) {
        for (const user of USERS) {
          for (const object of candidates) {
            const a = await baseline.check({ object, relation, subject: user });
            const b = await mutated.check({ object, relation, subject: user });
            assert(a.ok && b.ok);
            assertEquals(
              b.value,
              a.value,
              `write+delete diverged at ${object}#${relation}@${user}`,
            );
          }
        }
      }
    }),
    { numRuns: SEEDS },
  );
});
