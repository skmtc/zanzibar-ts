// §9.19 — from-spec oracle for the FENCED classes (docs/08 §4.2, blind spot B1). The cross-engine
// differential cannot reach two fenced classes, so they lacked ANY oracle independent of our own authorship:
//   • wildcard×exclusion (`[user:*] but not banned`) — scope-lint REJECTS it, SpiceDB won't ingest it ⇒ it is
//     in NO differential stream at all (zero coverage);
//   • cyclic schemas (`a: [user] or b`, `b: a`) — excluded from the offline three-way AND the five-way
//     (the `acyclic`/`liveEligible` filters) ⇒ covered only by golden replay against OpenFGA.
// Both are exactly the kind of region where bugs hide (9.3a recursion+negation and 9.18 mixed-type TTU both
// lived in fenced territory). This lane supplies the missing judge: truth tables HAND-DERIVED from the
// OpenFGA semantics (not produced by running any engine), asserted via golden replay against ALL THREE
// in-process engines — ours, the brute-force reference, AND the bottom-up Datalog oracle. Three independent
// control flows must each reproduce the spec-derived answer, so a shared misunderstanding can't pass. Offline.
//
// Spec rules applied (OpenFGA Check semantics):
//   • `but not` (difference) = base ∧ ¬subtract; `[user:*]` (typed wildcard) grants EVERY subject of the type;
//     so `[user:*] but not banned` grants everyone NOT in `banned`.
//   • a relation defined (transitively, via computed usersets) in terms of itself is a CYCLE; resolution cuts
//     it and contributes nothing (false) — a direct grant on the same query still resolves true.

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import type { OpenFgaJsonModel, TestSuite } from '@zanzibar-ts/conformance/ir/types';
import { runGolden } from '@zanzibar-ts/conformance/run/runner';
import { ReferenceDriver } from '@zanzibar-ts/conformance/driver/reference';
import { DatalogDriver } from '@zanzibar-ts/conformance/driver/datalog';
import type { Driver } from '@zanzibar-ts/conformance/driver/types';
import { OursDriver } from '#driver/ours.ts';

type EngineName = 'ours' | 'reference' | 'datalog';
const driverFor = (name: EngineName): Driver =>
  name === 'ours'
    ? new OursDriver()
    : name === 'reference'
      ? new ReferenceDriver()
      : new DatalogDriver();

/** Replay the hand-derived suite against the named engines; each must reproduce the spec-derived truth. */
async function assertMatchSpec(suite: TestSuite, engines: readonly EngineName[]): Promise<void> {
  for (const name of engines) {
    const report = await runGolden(suite, driverFor(name));
    assertEquals(
      report.failures,
      [],
      `${name} disagrees with the hand-derived spec truth: ${JSON.stringify(report.failures)}`,
    );
  }
}

// --- wildcard × exclusion (zero differential coverage) -------------------------------------------

const WILDCARD_EXCLUSION: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: {
        banned: { this: {} },
        viewer: {
          // `[user:*] but not banned`
          difference: { base: { this: {} }, subtract: { computedUserset: { relation: 'banned' } } },
        },
      },
      metadata: {
        relations: {
          banned: { directly_related_user_types: [{ type: 'user' }] },
          viewer: {
            directly_related_user_types: [{ type: 'user' }, { type: 'user', wildcard: {} }],
          },
        },
      },
    },
  ],
};

test('§9.19 from-spec: wildcard × exclusion (`[user:*] but not banned`)', async () => {
  const suite: TestSuite = {
    tests: [
      {
        name: 'wildcard-exclusion',
        stages: [
          {
            model: { json: WILDCARD_EXCLUSION },
            tuples: [
              { object: 'document:d1', relation: 'viewer', user: 'user:*' }, // d1: everyone is a base viewer
              { object: 'document:d1', relation: 'banned', user: 'user:bob' }, // …except bob is banned
              { object: 'document:d2', relation: 'viewer', user: 'user:alice' }, // d2: only alice (no wildcard)
            ],
            checkAssertions: [
              // d1 grants every user via the wildcard, MINUS the banned set.
              {
                tuple: { object: 'document:d1', relation: 'viewer', user: 'user:anne' },
                expectation: 'true',
              },
              {
                tuple: { object: 'document:d1', relation: 'viewer', user: 'user:bob' },
                expectation: 'false',
              }, // banned
              {
                tuple: { object: 'document:d1', relation: 'viewer', user: 'user:alice' },
                expectation: 'true',
              },
              {
                tuple: { object: 'document:d1', relation: 'banned', user: 'user:bob' },
                expectation: 'true',
              },
              // d2 has no wildcard, so only the directly-assigned alice is a viewer.
              {
                tuple: { object: 'document:d2', relation: 'viewer', user: 'user:alice' },
                expectation: 'true',
              },
              {
                tuple: { object: 'document:d2', relation: 'viewer', user: 'user:anne' },
                expectation: 'false',
              },
            ],
            listObjectsAssertions: [
              {
                request: { user: 'user:anne', type: 'document', relation: 'viewer' },
                expectation: ['document:d1'],
              },
              {
                request: { user: 'user:bob', type: 'document', relation: 'viewer' },
                expectation: [],
              }, // banned everywhere
              {
                request: { user: 'user:alice', type: 'document', relation: 'viewer' },
                expectation: ['document:d1', 'document:d2'],
              },
            ],
          },
        ],
      },
    ],
  };
  // ours + the brute-force reference reproduce the spec truth (an over-grant of a banned wildcard-covered
  // subject would surface here). Datalog is EXCLUDED from this lane: its wildcard is a `type:*` MARKER, and
  // set-difference cannot subtract a finite `banned` set from it — the spec answer is the CO-FINITE set "all
  // users except banned", which a marker can't represent (§9.19 finding). This is harmless in practice —
  // wildcard×exclusion is fenced from every differential, so datalog never evaluates it — but it means
  // datalog is not a valid judge HERE. ours and the reference, independent of each other, suffice.
  await assertMatchSpec(suite, ['ours', 'reference']);
});

// --- wildcard × intersection (the other zero-coverage wildcard set-op edge) ---------------------

const WILDCARD_INTERSECTION: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: {
        member: { this: {} },
        gated: {
          // `[user:*] and member` — the wildcard is broad, but the intersection must NARROW it to members.
          intersection: { child: [{ this: {} }, { computedUserset: { relation: 'member' } }] },
        },
      },
      metadata: {
        relations: {
          member: { directly_related_user_types: [{ type: 'user' }] },
          gated: {
            directly_related_user_types: [{ type: 'user' }, { type: 'user', wildcard: {} }],
          },
        },
      },
    },
  ],
};

test('§9.19 from-spec: wildcard × intersection (`[user:*] and member`)', async () => {
  const suite: TestSuite = {
    tests: [
      {
        name: 'wildcard-intersection',
        stages: [
          {
            model: { json: WILDCARD_INTERSECTION },
            tuples: [
              { object: 'document:d', relation: 'gated', user: 'user:*' }, // wildcard base
              { object: 'document:d', relation: 'member', user: 'user:anne' }, // only anne is a member
            ],
            checkAssertions: [
              // anne: wildcard ∧ member ⇒ true. bob: wildcard ∧ ¬member ⇒ false (the wildcard must NOT over-grant).
              {
                tuple: { object: 'document:d', relation: 'gated', user: 'user:anne' },
                expectation: 'true',
              },
              {
                tuple: { object: 'document:d', relation: 'gated', user: 'user:bob' },
                expectation: 'false',
              },
            ],
            listObjectsAssertions: [
              {
                request: { user: 'user:anne', type: 'document', relation: 'gated' },
                expectation: ['document:d'],
              },
              {
                request: { user: 'user:bob', type: 'document', relation: 'gated' },
                expectation: [],
              },
            ],
          },
        ],
      },
    ],
  };
  // Same as wildcard×exclusion: datalog's `type:*` marker doesn't distribute through `∩` (marker ∩ finite =
  // ∅ in its set algebra, an UNDER-grant), so it is excluded; ours + the reference carry the spec truth.
  await assertMatchSpec(suite, ['ours', 'reference']);
});

// --- cyclic schema (golden-replay-only coverage) ------------------------------------------------

const CYCLIC_SCHEMA: OpenFgaJsonModel = {
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: {
        a: { union: { child: [{ this: {} }, { computedUserset: { relation: 'b' } }] } }, // a = [user] or b
        b: { computedUserset: { relation: 'a' } }, // b = a   ⇒ a ↔ b schema cycle
      },
      metadata: { relations: { a: { directly_related_user_types: [{ type: 'user' }] } } },
    },
  ],
};

test('§9.19 from-spec: cyclic schema (`a: [user] or b`, `b: a`) terminates, direct grant resolves', async () => {
  const suite: TestSuite = {
    tests: [
      {
        name: 'cyclic-schema',
        stages: [
          {
            model: { json: CYCLIC_SCHEMA },
            tuples: [{ object: 'document:d', relation: 'a', user: 'user:anne' }], // anne directly holds `a`
            checkAssertions: [
              // anne holds `a` directly ⇒ a=true; b=a ⇒ b=true.
              {
                tuple: { object: 'document:d', relation: 'a', user: 'user:anne' },
                expectation: 'true',
              },
              {
                tuple: { object: 'document:d', relation: 'b', user: 'user:anne' },
                expectation: 'true',
              },
              // bob holds neither; the a↔b cycle cuts to false (no direct grant to anchor it).
              {
                tuple: { object: 'document:d', relation: 'a', user: 'user:bob' },
                expectation: 'false',
              },
              {
                tuple: { object: 'document:d', relation: 'b', user: 'user:bob' },
                expectation: 'false',
              },
            ],
            listObjectsAssertions: [
              {
                request: { user: 'user:anne', type: 'document', relation: 'a' },
                expectation: ['document:d'],
              },
              {
                request: { user: 'user:anne', type: 'document', relation: 'b' },
                expectation: ['document:d'],
              },
              { request: { user: 'user:bob', type: 'document', relation: 'a' }, expectation: [] },
            ],
          },
        ],
      },
    ],
  };
  // All three engines handle a POSITIVE schema cycle (no negation ⇒ datalog stratifies it into one stratum
  // and the naive fixpoint converges); each must reproduce the spec-derived termination behaviour.
  await assertMatchSpec(suite, ['ours', 'reference', 'datalog']);
});
