// Scope/fence linter (CHECKLIST §0.2, matrix §5). Detects EXCLUDED constructs in a model and
// requires the case to be fenced — so an out-of-scope case can't slip into the cross-engine corpus
// and fail differentially with a confusing message. Complements the structural validator.
//
// Detected (conservatively):
//   - cycle: a computed-userset reference cycle (e.g. `a: b`, `b: a`). TTU recursion (the legal
//     folder-hierarchy pattern, `viewer: viewer from parent`) is NOT a cycle and is not flagged.
//   - wildcard-exclusion: a `difference` whose base resolves to a relation with a `[user:*]` wildcard.
//
// This is not a full OpenFGA validator (the live server validates in Phase 1); it only fences the
// known-excluded patterns from matrix §5.

import { match, P } from 'ts-pattern';
import type {
  OpenFgaJsonModel,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '@/ir/openfga-model.ts';
import type { FenceReason, ModelSource, TestSuite } from '@/ir/types.ts';
import { validateSuite } from '@/ir/validate.ts';
import type { ValidationError, ValidationResult } from '@/ir/validate.ts';

const nodeKey = (type: string, relation: string): string => `${type}#${relation}`;

// --- cycle detection (computed-userset edges only) ----------------------------------------------

function collectComputedRefs(userset: OpenFgaUserset, out: Set<string>): void {
  match(userset)
    .with({ this: P._ }, () => {})
    .with({ computedUserset: P.select() }, (cu) => {
      out.add(cu.relation);
    })
    .with({ tupleToUserset: P._ }, () => {}) // cross-object; excluded from the same-type cycle graph
    .with({ union: P.select() }, (u) => {
      for (const c of u.child) collectComputedRefs(c, out);
    })
    .with({ intersection: P.select() }, (i) => {
      for (const c of i.child) collectComputedRefs(c, out);
    })
    .with({ difference: P.select() }, (d) => {
      collectComputedRefs(d.base, out);
      collectComputedRefs(d.subtract, out);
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

function detectCycle(model: OpenFgaJsonModel): boolean {
  const adjacency = new Map<string, ReadonlySet<string>>();
  for (const def of model.type_definitions) {
    for (const [relation, userset] of Object.entries(def.relations ?? {})) {
      const refs = new Set<string>();
      collectComputedRefs(userset, refs);
      adjacency.set(
        nodeKey(def.type, relation),
        new Set([...refs].map((r) => nodeKey(def.type, r))),
      );
    }
  }
  return hasCycle(adjacency);
}

// --- wildcard × exclusion detection -------------------------------------------------------------

function wildcardRelations(def: OpenFgaTypeDefinition): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [relation, meta] of Object.entries(def.metadata?.relations ?? {})) {
    if ((meta.directly_related_user_types ?? []).some((r) => r.wildcard !== undefined)) {
      out.add(relation);
    }
  }
  return out;
}

type Difference = { readonly base: OpenFgaUserset; readonly subtract: OpenFgaUserset };

function collectDifferences(userset: OpenFgaUserset, out: Difference[]): void {
  match(userset)
    .with({ this: P._ }, () => {})
    .with({ computedUserset: P._ }, () => {})
    .with({ tupleToUserset: P._ }, () => {})
    .with({ union: P.select() }, (u) => {
      for (const c of u.child) collectDifferences(c, out);
    })
    .with({ intersection: P.select() }, (i) => {
      for (const c of i.child) collectDifferences(c, out);
    })
    .with({ difference: P.select() }, (d) => {
      out.push(d);
      collectDifferences(d.base, out);
      collectDifferences(d.subtract, out);
    })
    .exhaustive();
}

function baseHasWildcard(
  base: OpenFgaUserset,
  ownerRelation: string,
  wildcards: ReadonlySet<string>,
): boolean {
  return match(base)
    .with({ this: P._ }, () => wildcards.has(ownerRelation))
    .with({ computedUserset: P.select() }, (cu) => wildcards.has(cu.relation))
    .with({ tupleToUserset: P._ }, () => false)
    .with(
      { union: P.select() },
      (u) => u.child.some((c) => baseHasWildcard(c, ownerRelation, wildcards)),
    )
    .with(
      { intersection: P.select() },
      (i) => i.child.some((c) => baseHasWildcard(c, ownerRelation, wildcards)),
    )
    .with({ difference: P.select() }, (d) => baseHasWildcard(d.base, ownerRelation, wildcards))
    .exhaustive();
}

function detectWildcardExclusion(model: OpenFgaJsonModel): boolean {
  for (const def of model.type_definitions) {
    const wildcards = wildcardRelations(def);
    if (wildcards.size === 0) continue;
    for (const [relation, userset] of Object.entries(def.relations ?? {})) {
      const diffs: Difference[] = [];
      collectDifferences(userset, diffs);
      if (diffs.some((d) => baseHasWildcard(d.base, relation, wildcards))) return true;
    }
  }
  return false;
}

// --- public ------------------------------------------------------------------------------------

function resolveJson(model: ModelSource): OpenFgaJsonModel | undefined {
  return match(model)
    .with({ json: P.select() }, (json) => json)
    .with({ dsl: P.any }, () => undefined)
    .exhaustive();
}

/** Flag cases that use an excluded construct without being fenced for it (matrix §5). */
export function lintScope(suite: TestSuite): ValidationResult {
  const errors: ValidationError[] = [];
  for (const testCase of suite.tests) {
    for (const stage of testCase.stages) {
      const json = resolveJson(stage.model);
      if (json === undefined) continue; // un-lowered DSL is the validator's error to raise
      const reasons: FenceReason[] = [];
      if (detectCycle(json)) reasons.push('cycle');
      if (detectWildcardExclusion(json)) reasons.push('wildcard-exclusion');
      if (reasons.length > 0 && testCase.fenced === undefined) {
        errors.push({
          case: testCase.name,
          message: `model uses excluded construct(s) [${reasons.join(', ')}]; ` +
            `fence the case (e.g. fenced: "${reasons[0]}")`,
        });
      }
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

/** Convenience: structural validation + scope lint, errors merged. The loader uses this. */
export function validateAndLintSuite(suite: TestSuite): ValidationResult {
  const v = validateSuite(suite);
  const l = lintScope(suite);
  const errors = [
    ...(v.ok ? [] : v.errors),
    ...(l.ok ? [] : l.errors),
  ];
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
