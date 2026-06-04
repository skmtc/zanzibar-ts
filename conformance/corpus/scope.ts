// C1–C8 scope filter for imported corpus (CHECKLIST §2.1). A model is in-scope iff it uses only
// common-core constructs — no tuple-to-userset (C9+), no typed wildcard, no conditions.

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

export function isCommonCore(model: OpenFgaJsonModel): boolean {
  if (model.conditions !== undefined && Object.keys(model.conditions).length > 0) return false;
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
