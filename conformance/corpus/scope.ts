// Scope filters for the imported corpus (CHECKLIST §2.1, §9.18). Two predicates:
//   • `isCommonCore` — the STRICT C1–C8 predicate (no TTU, no wildcard, no conditions). Still used by the
//     generated-stream test to assert the C1–C8 arbitrary never drifts out of common core.
//   • `isInScope` — the WIDENED predicate the importer uses now that TTU (C9–C11, Phase 4) and typed
//     wildcards are fully supported. The only model-level construct still FENCED in v1 is conditions /
//     caveats (CEL — the abac_tests.yaml domain, matrix §4). The two model-detectable matrix §5 fences
//     (a computed-userset cycle, wildcard×exclusion) are caught downstream by `validateAndLintSuite` — an
//     unfenced case using them is rejected — so they aren't re-detected here. Contextual tuples (a
//     query-time feature) are filtered in the importer.

import { match, P } from 'ts-pattern';
import type { OpenFgaJsonModel, OpenFgaUserset } from '@/ir/openfga-model.ts';

function usesTtu(userset: OpenFgaUserset): boolean {
  return match(userset)
    .with({ tupleToUserset: P._ }, () => true)
    .with({ union: P.select() }, (u) => u.child.some(usesTtu))
    .with({ intersection: P.select() }, (i) => i.child.some(usesTtu))
    .with({ difference: P.select() }, (d) => usesTtu(d.base) || usesTtu(d.subtract))
    .otherwise(() => false);
}

const usesConditions = (model: OpenFgaJsonModel): boolean =>
  model.conditions !== undefined && Object.keys(model.conditions).length > 0;

/** Strict C1–C8: no TTU, no typed wildcard, no conditions. */
export function isCommonCore(model: OpenFgaJsonModel): boolean {
  if (usesConditions(model)) return false;
  for (const def of model.type_definitions) {
    for (const userset of Object.values(def.relations ?? {})) {
      if (usesTtu(userset)) return false;
    }
    for (const meta of Object.values(def.metadata?.relations ?? {})) {
      if ((meta.directly_related_user_types ?? []).some((r) => r.wildcard !== undefined)) {
        return false;
      }
    }
  }
  return true;
}

/** Widened v1 scope (§9.18): everything except conditions/caveats (CEL). TTU + wildcards admitted. */
export function isInScope(model: OpenFgaJsonModel): boolean {
  return !usesConditions(model);
}
