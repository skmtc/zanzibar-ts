// CHECKLIST §16.5 — `engine.explain` surfaces the §6 tracer as a structured why-allowed/why-denied.
// It must (1) agree with `check` on the decision, (2) record the resolution path, and (3) route an
// evaluation error to the Outcome error channel exactly like `check`.

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import { createEngine, formatExplanation } from '#mod.ts';
import { condition, defineModel } from '#model/define.ts';

const model = defineModel((t) => ({
  user: t.type(),
  group: t.type({ member: t.assign('user', 'group#member') }),
  document: t.type({
    viewer: t.or(t.assign('user', 'group#member'), t.from('editor')),
    editor: t.assign('user'),
  }),
}));

test('explain agrees with check and records the granting path (allow)', async () => {
  const engine = createEngine(model);
  await engine.write([
    { object: 'group:eng', relation: 'member', subject: 'user:anne' },
    { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
  ]);

  const decision = await engine.check({
    object: 'document:readme',
    relation: 'viewer',
    subject: 'user:anne',
  });
  const explained = await engine.explain({
    object: 'document:readme',
    relation: 'viewer',
    subject: 'user:anne',
  });

  assertEquals(explained.ok, true);
  if (!explained.ok) return;
  // decision matches check
  assertEquals(decision, { ok: true, value: explained.value.decision });
  assertEquals(explained.value.decision, true);
  // the path is non-empty and its LAST event is the top-level query (post-order root)
  const root = explained.value.path[explained.value.path.length - 1];
  assertEquals(
    { object: root.object, relation: root.relation, subject: root.subject, result: root.result },
    { object: 'document:readme', relation: 'viewer', subject: 'user:anne', result: true },
  );
  // the path includes the indirect grant via the group userset
  assertEquals(
    explained.value.path.some(
      (e) => e.object === 'group:eng' && e.relation === 'member' && e.result === true,
    ),
    true,
  );
  // stats are self-consistent with the recorded events
  assertEquals(explained.value.stats.total, explained.value.path.length);
});

test('explain renders a human-readable verdict header', async () => {
  const engine = createEngine(model);
  await engine.write([{ object: 'document:readme', relation: 'editor', subject: 'user:bob' }]);

  const allow = await engine.explain({
    object: 'document:readme',
    relation: 'viewer',
    subject: 'user:bob',
  });
  const deny = await engine.explain({
    object: 'document:readme',
    relation: 'viewer',
    subject: 'user:zed',
  });

  assertEquals(allow.ok && formatExplanation(allow.value).startsWith('ALLOW '), true);
  assertEquals(deny.ok && formatExplanation(deny.value).startsWith('DENY '), true);
  // every path line is indented under the header
  if (allow.ok) {
    const lines = formatExplanation(allow.value).split('\n');
    assertEquals(
      lines.slice(1).every((l) => l.startsWith('  ')),
      true,
    );
  }
});

test('explain routes an evaluation error to the Outcome error channel (like check)', async () => {
  const conditioned = defineModel(
    (t) => ({
      user: t.type(),
      document: t.type({ viewer: t.assign(t.with('user', 'unexpired')) }),
    }),
    {
      conditions: {
        unexpired: condition('now < expiry', { now: 'timestamp', expiry: 'timestamp' }),
      },
    },
  );
  const engine = createEngine(conditioned);
  await engine.write([
    {
      object: 'document:readme',
      relation: 'viewer',
      subject: 'user:anne',
      condition: { name: 'unexpired', context: { expiry: '2026-12-31T00:00:00Z' } },
    },
  ]);

  // `now` is missing → both check and explain surface `condition_error`
  assertEquals(
    await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
    { ok: false, error: 'condition_error' },
  );
  assertEquals(
    await engine.explain({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
    { ok: false, error: 'condition_error' },
  );
});

test('a per-call explain tracer is independent of an engine-wide tracer', async () => {
  // even with no engine tracer configured, explain still records its own path
  const engine = createEngine(model);
  await engine.write([{ object: 'document:readme', relation: 'editor', subject: 'user:bob' }]);
  const explained = await engine.explain({
    object: 'document:readme',
    relation: 'viewer',
    subject: 'user:bob',
  });
  assertEquals(explained.ok && explained.value.path.length > 0, true);
});
