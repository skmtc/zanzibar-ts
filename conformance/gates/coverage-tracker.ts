// G1 coverage tracker (CHECKLIST § Correctness gates / §2.3). Analyses which construct-combination
// cells (coverage-matrix.ts) a model exercises, accumulates hits across a corpus, and reports unhit
// in-scope cells — so "the corpus covers the space" is measured, not assumed.

import { match, P } from 'ts-pattern';
import type {
  OpenFgaJsonModel,
  OpenFgaRelationReference,
  OpenFgaUserset,
} from '@/ir/openfga-model.ts';
import { cellIds } from '@/gates/coverage-matrix.ts';

function hasThis(userset: OpenFgaUserset): boolean {
  return match(userset)
    .with({ this: P._ }, () => true)
    .with({ computedUserset: P._ }, () => false)
    .with({ tupleToUserset: P._ }, () => false)
    .with({ union: P.select() }, (u) => u.child.some(hasThis))
    .with({ intersection: P.select() }, (i) => i.child.some(hasThis))
    .with({ difference: P.select() }, (d) => hasThis(d.base) || hasThis(d.subtract))
    .exhaustive();
}

function classifyDrut(drut: readonly OpenFgaRelationReference[], hit: Set<string>): void {
  if (drut.some((r) => r.relation !== undefined)) hit.add('C4:userset-subject');
  const plainTypes = drut.filter((r) => r.relation === undefined && r.wildcard === undefined);
  if (plainTypes.length >= 2) hit.add('C3:direct-multi-type');
  else if (plainTypes.length === 1 && drut.length === 1) hit.add('C2:direct-single');
}

function classifyRelation(
  userset: OpenFgaUserset,
  drut: readonly OpenFgaRelationReference[],
  hit: Set<string>,
): void {
  if (hasThis(userset)) classifyDrut(drut, hit);
  match(userset)
    .with({ this: P._ }, () => {}) // covered via DRUT
    .with({ computedUserset: P._ }, () => hit.add('C5:computed-alias'))
    .with({ tupleToUserset: P._ }, () => hit.add('C9:ttu-arrow')) // C9 — the bare arrow
    .with({ union: P.select() }, (u) => {
      const hasThisChild = u.child.some((c) => hasThis(c));
      const hasComputed = u.child.some((c) => 'computedUserset' in c);
      const hasTtuChild = u.child.some((c) => 'tupleToUserset' in c);
      if (hasThisChild && hasComputed) hit.add('C6:union-this-computed');
      if (hasThisChild && hasTtuChild) hit.add('C10:ttu-union'); // C10 — direct base + arrow
      if (u.child.length >= 3) hit.add('C6:union-multi-child');
      if (!hasThisChild) hit.add('C6:union-computed-only');
    })
    .with({ intersection: P.select() }, (i) => {
      hit.add(i.child.length >= 3 ? 'C7:intersection-multi' : 'C7:intersection-pair');
    })
    .with({ difference: P.select() }, (d) => {
      hit.add(hasThis(d.base) ? 'C8:exclusion-blended' : 'C8:exclusion-computed');
    })
    .exhaustive();
  if (hasNestedSetOp(userset)) hit.add('C11:nested-set-ops'); // C11 — a set op inside another
}

const isSetNode = (u: OpenFgaUserset): boolean =>
  'union' in u || 'intersection' in u || 'difference' in u;

function setChildren(u: OpenFgaUserset): readonly OpenFgaUserset[] {
  return match(u)
    .with({ union: P.select() }, (n) => n.child)
    .with({ intersection: P.select() }, (n) => n.child)
    .with({ difference: P.select() }, (n) => [n.base, n.subtract])
    .otherwise(() => []);
}

/** A set operator nested directly inside another set operator, anywhere in the tree (C11). */
function hasNestedSetOp(u: OpenFgaUserset): boolean {
  if (isSetNode(u) && setChildren(u).some(isSetNode)) return true;
  return setChildren(u).some(hasNestedSetOp);
}

export function cellsHitByModel(model: OpenFgaJsonModel): ReadonlySet<string> {
  const hit = new Set<string>();
  if (model.type_definitions.length > 0) hit.add('C1:type-def');
  for (const def of model.type_definitions) {
    const meta = def.metadata?.relations ?? {};
    for (const [name, userset] of Object.entries(def.relations ?? {})) {
      classifyRelation(userset, meta[name]?.directly_related_user_types ?? [], hit);
    }
  }
  return hit;
}

export class CoverageTracker {
  readonly #hit = new Set<string>();

  record(model: OpenFgaJsonModel): void {
    for (const cell of cellsHitByModel(model)) this.#hit.add(cell);
  }

  hit(): ReadonlySet<string> {
    return this.#hit;
  }

  unhit(): readonly string[] {
    return cellIds().filter((id) => !this.#hit.has(id));
  }

  saturated(): boolean {
    return this.unhit().length === 0;
  }
}
