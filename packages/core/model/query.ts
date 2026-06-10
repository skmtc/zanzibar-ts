// Read-side lookups over the built `Model` (CHECKLIST §3.2). Used by the evaluator to resolve a
// relation's rewrite, surfacing the canonical `type_not_found` / `relation_not_found` categories as
// values (the evaluator lifts them into its error channel).

import type { ErrorCategory } from '@zanzibar-ts/model/errors';
import { err, ok, type Result } from '#result.ts';
import type { Model, RelationDef } from '#model/types.ts';

export interface LookupError {
  readonly category: ErrorCategory;
  readonly message: string;
}

/** Resolve the `RelationDef` for `type#relation`, or the categorized reason it cannot be found. */
export function relationDef(
  model: Model,
  type: string,
  relation: string,
): Result<RelationDef, LookupError> {
  const typeDef = model.types.get(type);
  if (typeDef === undefined) {
    return err({ category: 'type_not_found', message: `type "${type}" is not defined` });
  }
  const def = typeDef.relations.get(relation);
  if (def === undefined) {
    return err({
      category: 'relation_not_found',
      message: `relation "${relation}" not on type "${type}"`,
    });
  }
  return ok(def);
}

/** Whether tuples may be written to `type#relation` (assignable ⇒ non-empty restrictions, matrix §1). */
export function isAssignable(model: Model, type: string, relation: string): boolean {
  const def = relationDef(model, type, relation);
  return def.ok && def.value.assignableTypes.length > 0;
}
