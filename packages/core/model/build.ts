// Ingest an OpenFGA JSON model → the internal `{ assignableTypes, rewrite }` IR (CHECKLIST §3.2,
// matrix §1). Two passes: (1) lower every relation's rewrite + assignable restrictions, (2) validate
// references (dangling computed-userset / type-restriction) and the assignable⇔this invariant.
// Failures are VALUES (`Result`), not throws (docs/07-engine-api).

import { match, P } from 'ts-pattern';
import type {
  OpenFgaCondition,
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaUserset,
} from '@zanzibar-ts/model/openfga-model';
import type { ErrorCategory } from '@zanzibar-ts/model/errors';
import { err, ok, type Result } from '#result.ts';
import { freeVariables, parseCel } from '#eval/cel/cel.ts';
import type {
  CelType,
  ConditionDef,
  Model,
  RelationDef,
  RewriteExpr,
  TypeDef,
  TypeRestriction,
} from '#model/types.ts';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';

/** The in-scope CEL parameter types (docs/13 §15). A param of any other type is rejected at build — fail-closed,
 * never silently mis-evaluated. The expression-level subset (no regex/macros) is enforced by the CEL parser (15.4). */
const CEL_TYPES: ReadonlyMap<string, CelType> = new Map([
  ['TYPE_NAME_INT', 'int'],
  ['TYPE_NAME_UINT', 'uint'],
  ['TYPE_NAME_DOUBLE', 'double'],
  ['TYPE_NAME_BOOL', 'bool'],
  ['TYPE_NAME_STRING', 'string'],
  ['TYPE_NAME_TIMESTAMP', 'timestamp'],
  ['TYPE_NAME_DURATION', 'duration'],
]);

/** A `buildModel` failure: a `category` (validation / unsupported / …) plus a human-readable `message`. */
export interface ModelError {
  /** The error class, used to map the failure to an engine-level error category. */
  readonly category: ErrorCategory;
  /** A human-readable description of what was rejected and why. */
  readonly message: string;
}

const modelErr = (category: ErrorCategory, message: string): ModelError => ({ category, message });

// Max rewrite-tree nesting depth (§9.20, fuzz-found). The lowering / `containsThis` / validation / evaluator
// passes all recurse on the rewrite tree, so an unbounded-depth model overflows the stack (a DoS at model
// load). Real models nest <10 deep; OpenFGA likewise bounds model complexity. We reject deeper models with a
// `validation` error instead of crashing. The check below is itself depth-BOUNDED (it stops recursing once the
// budget is exhausted), so it cannot overflow on the very input it guards against.
/** Max rewrite-tree nesting depth (§9.20); models nesting deeper are rejected with a `validation` error. */
export const MAX_REWRITE_DEPTH = 256;

/** True if `node` nests deeper than `remaining` allows. Recurses at most `remaining + 1` levels (returns at
 * `remaining < 0`), so it is safe on arbitrarily-deep input — unlike the unbounded passes it protects. */
function rewriteTooDeep(node: OpenFgaUserset, remaining: number): boolean {
  if (remaining < 0) return true;
  return match(node)
    .with({ this: P._ }, () => false)
    .with({ computedUserset: P._ }, () => false)
    .with({ tupleToUserset: P._ }, () => false)
    .with({ union: P.select() }, (u) => u.child.some((c) => rewriteTooDeep(c, remaining - 1)))
    .with({ intersection: P.select() }, (i) =>
      i.child.some((c) => rewriteTooDeep(c, remaining - 1)),
    )
    .with(
      { difference: P.select() },
      (d) => rewriteTooDeep(d.base, remaining - 1) || rewriteTooDeep(d.subtract, remaining - 1),
    )
    .exhaustive();
}

/** Lower one OpenFGA untagged userset into the internal tagged `RewriteExpr`. */
function lowerRewrite(node: OpenFgaUserset): RewriteExpr {
  return match(node)
    .with({ this: P._ }, (): RewriteExpr => ({ kind: 'this' }))
    .with(
      { computedUserset: P.select() },
      (cu): RewriteExpr => ({ kind: 'computed', relation: cu.relation }),
    )
    .with(
      { tupleToUserset: P.select() },
      (ttu): RewriteExpr => ({
        kind: 'tupleToUserset',
        tupleset: ttu.tupleset.relation,
        computedRelation: ttu.computedUserset.relation,
      }),
    )
    .with(
      { union: P.select() },
      (u): RewriteExpr => ({
        kind: 'union',
        children: u.child.map(lowerRewrite),
      }),
    )
    .with(
      { intersection: P.select() },
      (i): RewriteExpr => ({
        kind: 'intersection',
        children: i.child.map(lowerRewrite),
      }),
    )
    .with(
      { difference: P.select() },
      (d): RewriteExpr => ({
        kind: 'exclusion',
        base: lowerRewrite(d.base),
        subtract: lowerRewrite(d.subtract),
      }),
    )
    .exhaustive();
}

/** Lower a `directly_related_user_types` entry into a `TypeRestriction` (carrying its `with <condition>`, §15). */
function lowerRestriction(ref: OpenFgaRelationReference): TypeRestriction {
  const cond = ref.condition !== undefined ? { condition: ref.condition } : {};
  if (ref.wildcard !== undefined) return { kind: 'wildcard', type: ref.type, ...cond };
  if (ref.relation !== undefined) {
    return { kind: 'userset', type: ref.type, relation: ref.relation, ...cond };
  }
  return { kind: 'type', type: ref.type, ...cond };
}

/** Lower one OpenFGA condition into the IR (docs/13 §15), fail-closed at every step:
 *  1. map each parameter's `type_name` to an in-scope {@link CelType} (out-of-scope type → `unsupported`);
 *  2. parse the CEL expression ONCE (`parseCel`) — a syntax error → `validation`, an out-of-subset construct
 *     (member access, macros, `in`, indexing, unknown functions) → `unsupported` (the fence signal);
 *  3. require every free variable in the expression to be a declared parameter (else → `validation`).
 * The parsed AST is stored on the `ConditionDef` so the evaluator only ever walks in-scope trees. */
function lowerCondition(cond: OpenFgaCondition): Result<ConditionDef, ModelError> {
  const parameters = new Map<string, CelType>();
  for (const [param, ptype] of Object.entries(cond.parameters ?? {})) {
    const celType = CEL_TYPES.get(ptype.type_name);
    if (celType === undefined) {
      return err(
        modelErr(
          'unsupported',
          `condition "${cond.name}" parameter "${param}" has out-of-scope CEL type "${ptype.type_name}" ` +
            `(in-scope: int·uint·double·bool·string·timestamp·duration)`,
        ),
      );
    }
    parameters.set(param, celType);
  }

  const parsed = parseCel(cond.expression);
  if (!parsed.ok) {
    const category: ErrorCategory =
      parsed.error.kind === 'unsupported' ? 'unsupported' : 'validation';
    return err(modelErr(category, `condition "${cond.name}": ${parsed.error.message}`));
  }
  for (const variable of freeVariables(parsed.value)) {
    if (!parameters.has(variable)) {
      return err(
        modelErr(
          'validation',
          `condition "${cond.name}" references undeclared parameter "${variable}"`,
        ),
      );
    }
  }

  return ok({ name: cond.name, expression: cond.expression, parameters, ast: parsed.value });
}

function assignableTypesOf(
  def: OpenFgaTypeDefinition,
  relation: string,
): readonly TypeRestriction[] {
  const refs = def.metadata?.relations?.[relation]?.directly_related_user_types ?? [];
  return refs.map(lowerRestriction);
}

/** Does the rewrite tree contain a `this` node anywhere? (assignable⇔this invariant.) */
function containsThis(expr: RewriteExpr): boolean {
  return match(expr)
    .with({ kind: 'this' }, () => true)
    .with({ kind: 'computed' }, () => false)
    .with({ kind: 'tupleToUserset' }, () => false)
    .with({ kind: 'union' }, (u) => u.children.some(containsThis))
    .with({ kind: 'intersection' }, (i) => i.children.some(containsThis))
    .with({ kind: 'exclusion' }, (e) => containsThis(e.base) || containsThis(e.subtract))
    .exhaustive();
}

function lowerType(def: OpenFgaTypeDefinition): TypeDef {
  const relations = new Map<string, RelationDef>();
  for (const [name, userset] of Object.entries(def.relations ?? {})) {
    relations.set(name, {
      name,
      assignableTypes: assignableTypesOf(def, name),
      rewrite: lowerRewrite(userset),
    });
  }
  return { type: def.type, relations };
}

/** Validate that every `computed`/TTU reference resolves to a relation defined on `ownerType`. */
function validateRewriteRefs(expr: RewriteExpr, ownerType: TypeDef): ModelError | undefined {
  return match(expr)
    .with({ kind: 'this' }, () => undefined)
    .with({ kind: 'computed' }, (c) =>
      ownerType.relations.has(c.relation)
        ? undefined
        : modelErr(
            'relation_not_found',
            `dangling computed userset: relation "${c.relation}" not defined on type "${ownerType.type}"`,
          ),
    )
    .with({ kind: 'tupleToUserset' }, (t) =>
      ownerType.relations.has(t.tupleset)
        ? undefined
        : modelErr(
            'relation_not_found',
            `dangling tupleset: relation "${t.tupleset}" not defined on type "${ownerType.type}"`,
          ),
    )
    .with({ kind: 'union' }, (u) =>
      firstError(u.children, (c) => validateRewriteRefs(c, ownerType)),
    )
    .with({ kind: 'intersection' }, (i) =>
      firstError(i.children, (c) => validateRewriteRefs(c, ownerType)),
    )
    .with(
      { kind: 'exclusion' },
      (e) => validateRewriteRefs(e.base, ownerType) ?? validateRewriteRefs(e.subtract, ownerType),
    )
    .exhaustive();
}

function firstError<T>(
  items: readonly T[],
  check: (item: T) => ModelError | undefined,
): ModelError | undefined {
  for (const item of items) {
    const e = check(item);
    if (e !== undefined) return e;
  }
  return undefined;
}

/** Validate a single restriction references a defined type (and, for usersets, a defined relation), and that
 * any `with <condition>` names a declared condition (§15). */
function validateRestriction(r: TypeRestriction, model: Model): ModelError | undefined {
  if (r.condition !== undefined && !model.conditions.has(r.condition)) {
    return modelErr(
      'validation',
      `restriction "[${r.type} with ${r.condition}]" references an undeclared condition`,
    );
  }
  return match(r)
    .with({ kind: 'type' }, (t) =>
      model.types.has(t.type)
        ? undefined
        : modelErr('type_not_found', `dangling type restriction: type "${t.type}" is not defined`),
    )
    .with({ kind: 'wildcard' }, (w) =>
      model.types.has(w.type)
        ? undefined
        : modelErr(
            'type_not_found',
            `dangling wildcard restriction: type "${w.type}" is not defined`,
          ),
    )
    .with({ kind: 'userset' }, (u) => {
      const target = model.types.get(u.type);
      if (target === undefined) {
        return modelErr(
          'type_not_found',
          `dangling userset restriction: type "${u.type}" undefined`,
        );
      }
      return target.relations.has(u.relation)
        ? undefined
        : modelErr(
            'relation_not_found',
            `dangling userset restriction: relation "${u.relation}" not on type "${u.type}"`,
          );
    })
    .exhaustive();
}

function validateRelation(
  def: RelationDef,
  ownerType: TypeDef,
  model: Model,
): ModelError | undefined {
  // assignable ⇔ this invariant (matrix §1): storable iff the rewrite admits direct tuples.
  const hasThis = containsThis(def.rewrite);
  const hasAssignable = def.assignableTypes.length > 0;
  if (hasThis && !hasAssignable) {
    return modelErr(
      'validation',
      `relation "${ownerType.type}#${def.name}" uses "this" but declares no assignable types`,
    );
  }
  if (!hasThis && hasAssignable) {
    return modelErr(
      'validation',
      `relation "${ownerType.type}#${def.name}" declares assignable types but has no "this"`,
    );
  }
  const refErr = validateRewriteRefs(def.rewrite, ownerType);
  if (refErr !== undefined) return refErr;
  return firstError(def.assignableTypes, (r) => validateRestriction(r, model));
}

/**
 * Lower an OpenFGA JSON model into the engine's validated normalized `Model` IR (matrix §1).
 *
 * Lowers every relation's rewrite + assignable restrictions, then validates references (no dangling
 * computed-userset / type-restriction) and the assignable⇔`this` invariant. Failures are returned as
 * values, never thrown.
 *
 * @param json The OpenFGA JSON authorization model (schema 1.1) to ingest.
 * @returns `ok(Model)` on success, or `err(ModelError)` describing the first rejection.
 */
export function buildModel(json: OpenFgaJsonModel): Result<Model, ModelError> {
  // Reject pathologically-deep rewrites BEFORE the unbounded lowering pass runs (§9.20 — else it stack-overflows).
  for (const def of json.type_definitions) {
    for (const [name, userset] of Object.entries(def.relations ?? {})) {
      if (rewriteTooDeep(userset, MAX_REWRITE_DEPTH)) {
        return err(
          modelErr(
            'validation',
            `relation "${def.type}#${name}" rewrite nests deeper than ${MAX_REWRITE_DEPTH}`,
          ),
        );
      }
    }
  }

  const types = new Map<string, TypeDef>();
  for (const def of json.type_definitions) {
    if (types.has(def.type)) {
      return err(modelErr('validation', `duplicate type definition "${def.type}"`));
    }
    types.set(def.type, lowerType(def));
  }

  // Lower conditions (§15): map param types to the in-scope CEL subset (out-of-scope ⇒ rejected here).
  const conditions = new Map<string, ConditionDef>();
  for (const [name, cond] of Object.entries(json.conditions ?? {})) {
    const lowered = lowerCondition(cond);
    if (!lowered.ok) return lowered;
    conditions.set(name, lowered.value);
  }

  const model: Model = { types, conditions };

  for (const typeDef of types.values()) {
    for (const relation of typeDef.relations.values()) {
      const e = validateRelation(relation, typeDef, model);
      if (e !== undefined) return err(e);
    }
  }
  return ok(model);
}
