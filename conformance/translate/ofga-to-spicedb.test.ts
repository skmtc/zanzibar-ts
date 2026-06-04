import { assert, assertEquals } from '@std/assert';
import type { OpenFgaJsonModel } from '@/ir/openfga-model.ts';
import { commonCoreFixtures } from '@/fixtures/common-core.ts';
import { ttuFixtures } from '@/fixtures/ttu.ts';
import { translateToSpiceDb } from '@/translate/ofga-to-spicedb.ts';

const all = [...commonCoreFixtures, ...ttuFixtures];

function modelOf(tag: string): OpenFgaJsonModel {
  const f = all.find((x) => x.tag === tag);
  const stage = f?.case.stages[0];
  if (stage === undefined || !('json' in stage.model)) throw new Error(`no json model for ${tag}`);
  return stage.model.json;
}

const has = (schema: string, line: string) => schema.includes(line);

// Names are mangled (matrix §5): types `t_<name>`, relations `r_<name>`, synthetic `r_<name>_assigned`
// — so SpiceDB's `^[a-z][a-z0-9_]{1,62}[a-z0-9]$` accepts even single-char OpenFGA names (C11 a/b/c/x).

Deno.test('C2 pure-direct → plain relation, no split', () => {
  const { schema, blended } = translateToSpiceDb(modelOf('C2'));
  assert(has(schema, 'relation r_viewer: t_user'));
  assert(!schema.includes('_assigned'));
  assert(!schema.includes('permission r_viewer'));
  assertEquals(blended.size, 0);
});

Deno.test('C3 multi-type → relation r_viewer: t_user | t_service', () => {
  const { schema } = translateToSpiceDb(modelOf('C3'));
  assert(has(schema, 'relation r_viewer: t_user | t_service'));
});

Deno.test('C4 userset subject → relation r_viewer: t_group#r_member', () => {
  const { schema } = translateToSpiceDb(modelOf('C4'));
  assert(has(schema, 'relation r_viewer: t_group#r_member'));
});

Deno.test('C5 purely computed → permission, no synthetic relation', () => {
  const { schema, blended } = translateToSpiceDb(modelOf('C5'));
  assert(has(schema, 'permission r_can_read = r_viewer'));
  assert(!schema.includes('_assigned'));
  assert(!blended.has('document#can_read'));
});

Deno.test('C6 blended → r_viewer_assigned relation + permission r_viewer = r_viewer_assigned + r_editor', () => {
  const { schema, blended } = translateToSpiceDb(modelOf('C6'));
  assert(has(schema, 'relation r_viewer_assigned: t_user'));
  assert(has(schema, 'permission r_viewer = r_viewer_assigned + r_editor'));
  assert(blended.has('document#viewer'));
});

Deno.test('C7 intersection → permission r_can_edit = r_editor & r_active', () => {
  const { schema } = translateToSpiceDb(modelOf('C7'));
  assert(has(schema, 'permission r_can_edit = r_editor & r_active'));
});

Deno.test('C8 exclusion → permission r_can_edit = r_editor - r_banned', () => {
  const { schema } = translateToSpiceDb(modelOf('C8'));
  assert(has(schema, 'permission r_can_edit = r_editor - r_banned'));
});

Deno.test('C9 arrow → relation r_parent: t_folder + permission r_viewer = r_parent->r_viewer', () => {
  const { schema, blended } = translateToSpiceDb(modelOf('C9'));
  assert(has(schema, 'relation r_parent: t_folder'));
  assert(has(schema, 'permission r_viewer = r_parent->r_viewer'));
  assert(!blended.has('document#viewer')); // pure arrow, no this ⇒ not blended
});

Deno.test('C10 blended arrow → r_viewer_assigned + permission r_viewer = r_viewer_assigned + r_parent->r_viewer', () => {
  const { schema, blended } = translateToSpiceDb(modelOf('C10'));
  assert(has(schema, 'relation r_viewer_assigned: t_user'));
  assert(has(schema, 'permission r_viewer = r_viewer_assigned + r_parent->r_viewer'));
  assert(blended.has('document#viewer'));
});

Deno.test('C11 nested → permission r_x = (r_a + r_b) & r_c (parenthesized)', () => {
  const { schema } = translateToSpiceDb(modelOf('C11'));
  assert(has(schema, 'permission r_x = (r_a + r_b) & r_c'));
});

Deno.test('every type becomes a definition; user is empty', () => {
  const { schema } = translateToSpiceDb(modelOf('C2'));
  assert(has(schema, 'definition t_user {}'));
  assert(has(schema, 'definition t_document {'));
});
