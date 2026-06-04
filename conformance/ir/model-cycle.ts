// Schema-cycle detection (matrix §5 — cycles are EXCLUDED from the common core; tested per-engine).
// A relation-dependency graph over `type#relation` nodes with two edge kinds:
//   1. computed-userset edges (a `computedUserset` rewrite on the same type), and
//   2. userset type-restriction edges (a `directly_related_user_types` entry like `document#viewer`,
//      i.e. the relation's tuples may name a userset that loops back).
// A cycle through these is a self-referential model. OpenFGA + our reference fence it (terminate →
// false); SpiceDB's dispatch errors on it — a documented by-design divergence (matrix §5). So cyclic
// cases are excluded from the SpiceDB four-way comparison, NOT treated as bugs.
//
// TTU (arrow) edges are deliberately NOT followed: `viewer: viewer from parent` is the LEGAL folder-
// hierarchy recursion (scope-lint already exempts it), not a fenced cycle.

import { match, P } from 'ts-pattern';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@/ir/openfga-model.ts';

const nodeKey = (type: string, relation: string): string => `${type}#${relation}`;

function computedRefs(userset: OpenFgaUserset, ownerType: string, out: Set<string>): void {
  match(userset)
    .with({ this: P._ }, () => {})
    .with({ computedUserset: P.select() }, (cu) => out.add(nodeKey(ownerType, cu.relation)))
    .with({ tupleToUserset: P._ }, () => {}) // legal arrow recursion — not a fenced cycle
    .with({ union: P.select() }, (u) => {
      for (const c of u.child) computedRefs(c, ownerType, out);
    })
    .with({ intersection: P.select() }, (i) => {
      for (const c of i.child) computedRefs(c, ownerType, out);
    })
    .with({ difference: P.select() }, (d) => {
      computedRefs(d.base, ownerType, out);
      computedRefs(d.subtract, ownerType, out);
    })
    .exhaustive();
}

function hasCycle(adjacency: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  const gray = new Set<string>();
  const done = new Set<string>();

  const visit = (node: string): boolean => {
    gray.add(node);
    for (const next of adjacency.get(node) ?? new Set<string>()) {
      if (gray.has(next)) return true;
      if (!done.has(next) && adjacency.has(next) && visit(next)) return true;
    }
    gray.delete(node);
    done.add(node);
    return false;
  };

  for (const node of adjacency.keys()) {
    if (!done.has(node) && visit(node)) return true;
  }
  return false;
}

export function hasSchemaCycle(model: OpenFgaJsonModel): boolean {
  const adjacency = new Map<string, ReadonlySet<string>>();
  for (const def of model.type_definitions) {
    const meta = def.metadata?.relations ?? {};
    for (const [relation, userset] of Object.entries(def.relations ?? {})) {
      const edges = new Set<string>();
      computedRefs(userset, def.type, edges);
      for (const ref of meta[relation]?.directly_related_user_types ?? []) {
        if (ref.relation !== undefined) edges.add(nodeKey(ref.type, ref.relation));
      }
      adjacency.set(nodeKey(def.type, relation), edges);
    }
  }
  return hasCycle(adjacency);
}
