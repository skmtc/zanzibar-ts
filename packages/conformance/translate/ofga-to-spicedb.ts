// OpenFGA JSON model → SpiceDB (zed) schema translation (CHECKLIST §5.2, matrix §3). The one place
// with real translation logic: SpiceDB forbids a single name being both storable AND computed, so a
// **blended** OpenFGA relation (`[user] or editor`) is SPLIT into a synthetic storable relation
// `<name>_assigned` plus a canonical `permission <name>` that keeps the full computed meaning. The
// driver's `writeTuples` must remap blended-name writes to `<name>_assigned` — so this module also
// exposes the set of blended `type#relation` keys.
//
// Honest-oracle boundary: conformance-side; does NOT import `@zanzibar-ts/core`. Works on OpenFGA JSON directly.

import { match, P } from 'ts-pattern';
import type {
  OpenFgaJsonModel,
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '#ir/openfga-model.ts';

export interface SpiceDbSchema {
  readonly schema: string;
  /** `type#relation` keys (OpenFGA names) whose write the driver must redirect to the `_assigned` relation. */
  readonly blended: ReadonlySet<string>;
}

// Name mangling (matrix §5 naming divergence). SpiceDB requires names matching
// `^[a-z][a-z0-9_]{1,62}[a-z0-9]$` — so single/short OpenFGA names (`a`, `x`) are illegal. We prefix
// every type and relation so the SpiceDB name is always valid; the driver applies the SAME functions
// so writes/checks/listObjects line up. Object IDs are left untouched (SpiceDB's id grammar is permissive).
export const spiceType = (type: string): string => `t_${type}`;
export const spiceRel = (relation: string): string => `r_${relation}`;
/** The synthetic SpiceDB relation carrying a blended relation's direct tuples. */
export const assignedName = (relation: string): string => `r_${relation}_assigned`;

const blendedKey = (type: string, relation: string): string => `${type}#${relation}`;

function containsThis(node: OpenFgaUserset): boolean {
  return match(node)
    .with({ this: P._ }, () => true)
    .with({ computedUserset: P._ }, () => false)
    .with({ tupleToUserset: P._ }, () => false)
    .with({ union: P.select() }, (u) => u.child.some(containsThis))
    .with({ intersection: P.select() }, (i) => i.child.some(containsThis))
    .with({ difference: P.select() }, (d) => containsThis(d.base) || containsThis(d.subtract))
    .exhaustive();
}

const isSetNode = (node: OpenFgaUserset): boolean =>
  'union' in node || 'intersection' in node || 'difference' in node;

/** A SpiceDB type reference: `t_user`, `t_group#r_member` (userset), or `t_user:*` (wildcard). */
function refToSpice(ref: OpenFgaRelationReference): string {
  if (ref.wildcard !== undefined) return `${spiceType(ref.type)}:*`;
  if (ref.relation !== undefined) return `${spiceType(ref.type)}#${spiceRel(ref.relation)}`;
  return spiceType(ref.type);
}

/** Lower an OpenFGA rewrite to a SpiceDB permission expression. `thisName` is what `this` maps to. */
function expr(node: OpenFgaUserset, thisName: string): string {
  return match(node)
    .with({ this: P._ }, () => thisName)
    .with({ computedUserset: P.select() }, (cu) => spiceRel(cu.relation))
    .with(
      { tupleToUserset: P.select() },
      (t) => `${spiceRel(t.tupleset.relation)}->${spiceRel(t.computedUserset.relation)}`,
    )
    .with({ union: P.select() }, (u) => u.child.map((c) => sub(c, thisName)).join(' + '))
    .with({ intersection: P.select() }, (i) => i.child.map((c) => sub(c, thisName)).join(' & '))
    .with(
      { difference: P.select() },
      (d) => `${sub(d.base, thisName)} - ${sub(d.subtract, thisName)}`,
    )
    .exhaustive();
}

/** A nested set operator is parenthesized so SpiceDB precedence can't reinterpret it. */
function sub(node: OpenFgaUserset, thisName: string): string {
  const s = expr(node, thisName);
  return isSetNode(node) ? `(${s})` : s;
}

function translateType(def: OpenFgaTypeDefinition, blended: Set<string>): string {
  const relations: string[] = [];
  const permissions: string[] = [];
  const meta = def.metadata?.relations ?? {};

  for (const [name, userset] of Object.entries(def.relations ?? {})) {
    const refs = meta[name]?.directly_related_user_types ?? [];
    const typeList = refs.map(refToSpice).join(' | ');

    match(userset)
      .with({ this: P._ }, () => {
        // pure direct → a plain storable relation (C2–C4).
        relations.push(`\trelation ${spiceRel(name)}: ${typeList}`);
      })
      .otherwise((node) => {
        if (containsThis(node)) {
          // blended → synthetic storable relation + canonical permission (C6/C10).
          const synthetic = assignedName(name);
          relations.push(`\trelation ${synthetic}: ${typeList}`);
          permissions.push(`\tpermission ${spiceRel(name)} = ${expr(node, synthetic)}`);
          blended.add(blendedKey(def.type, name));
        } else {
          // purely computed → a permission, no storable relation (C5/C7/C8/C9/C11).
          permissions.push(`\tpermission ${spiceRel(name)} = ${expr(node, '')}`);
        }
      });
  }

  const body = [...relations, ...permissions];
  if (body.length === 0) return `definition ${spiceType(def.type)} {}`;
  return `definition ${spiceType(def.type)} {\n${body.join('\n')}\n}`;
}

export function translateToSpiceDb(model: OpenFgaJsonModel): SpiceDbSchema {
  const blended = new Set<string>();
  const definitions = model.type_definitions.map((def) => translateType(def, blended));
  return { schema: definitions.join('\n\n'), blended };
}
