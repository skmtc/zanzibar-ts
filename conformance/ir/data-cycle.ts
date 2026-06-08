// Data-cycle detection for fuzz fencing (matrix §5, at the DATA level). Companion to `model-cycle.ts`,
// which fences cyclic SCHEMAS. A userset-subject tuple `O#R @ S#SR` means "members of S#SR flow into
// O#R" — a dependency edge `O#R → S#SR` over concrete `object#relation` nodes. A cycle in that graph is
// cyclic membership DATA (e.g. group:g0#member@group:g1#member + group:g1#member@group:g0#member).
//
// OpenFGA / the reference / ours all FENCE such a cycle (cycle-detect → terminate). SpiceDB's Check does
// too, but its LookupResources / LookupSubjects dispatch ERRORS on it — the SAME by-design divergence as a
// schema cycle (matrix §5), only surfaced through generated tuples rather than the schema. `hasSchemaCycle`
// cannot see it (the schema is acyclic; the TUPLES form the loop), so the rich §8.2 fuzz lane fences on this
// to keep SpiceDB in the five-way for the acyclic-data majority. Verified live: cyclic group data makes the
// reference resolve listObjects while SpiceDB errors (`core/driver/fuzz-differential` triage, §8.2).

import { parseSubject } from '@/ir/subject.ts';
import type { Tuple } from '@/ir/types.ts';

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

/** True if the userset-membership graph induced by `tuples` contains a cycle (cyclic membership data). */
export function hasDataCycle(tuples: readonly Tuple[]): boolean {
  const adjacency = new Map<string, Set<string>>();
  for (const t of tuples) {
    const parsed = parseSubject(t.user);
    if (!parsed.ok || parsed.value.kind !== 'userset') continue;
    const s = parsed.value;
    const from = `${t.object}#${t.relation}`;
    const to = `${s.type}:${s.id}#${s.relation}`;
    const edges = adjacency.get(from) ?? new Set<string>();
    edges.add(to);
    adjacency.set(from, edges);
  }
  return hasCycle(adjacency);
}

/**
 * True if the OBJECT graph induced by direct-object-subject tuples contains a cycle — cyclic
 * tupleset/parent DATA. A tuple `O#R @ P` where `P` is a concrete OBJECT (an arrow parent, e.g.
 * `module:x#parent@document:y`) is an edge `O → P`; a cross-type parent loop (module→document→folder→module)
 * is a cycle here. OpenFGA / the reference / ours fence it (cut → terminate), but SpiceDB's arrow dispatch
 * ERRORS on it at query time — the same matrix §5 divergence as `hasDataCycle`, but for arrow tuplesets
 * rather than usersets, so `hasDataCycle` (userset-only) and `hasSchemaCycle` (the schema is acyclic) both
 * miss it. Leaf `user:` subjects are sinks (no outgoing tuple) → never on a cycle → harmless to include.
 */
export function hasObjectDataCycle(tuples: readonly Tuple[]): boolean {
  const adjacency = new Map<string, Set<string>>();
  for (const t of tuples) {
    const parsed = parseSubject(t.user);
    if (!parsed.ok || parsed.value.kind !== 'direct') continue; // a concrete object (or a leaf user) subject
    const edges = adjacency.get(t.object) ?? new Set<string>();
    edges.add(`${parsed.value.type}:${parsed.value.id}`);
    adjacency.set(t.object, edges);
  }
  return hasCycle(adjacency);
}
