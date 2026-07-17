// Structural parser: untrusted JSON → a typed `OpenFgaJsonModel` (CHECKLIST §12.2, docs/10-model-storage).
// Needed to re-hydrate a model persisted as TEXT by `D1ModelStore` (§12.3) AND for the Worker `/models`
// endpoint (§12.4) to accept untrusted model JSON — both impossible without `as` until now.
//
// SCOPE: structural SHAPE only (the right keys of the right primitive types, the untagged userset union has
// exactly one recognized variant). It does NOT validate semantics — dangling computed/type references and the
// assignable⇔`this` invariant remain `buildModel`'s job. The two compose: parse (shape) → buildModel (meaning).
//
// No `any`/`as`: every value is reached through `unknown` guards and the result is CONSTRUCTED fresh from
// validated primitives (so the returned object genuinely has the type — it is not a cast of the input, and
// unknown extra fields are dropped). BOTH recursive descents — the userset rewrite tree and a condition
// parameter's nested `generic_types` — are depth-bounded (shared `MAX_REWRITE_DEPTH`) so a deeply-nested
// adversarial model is rejected with a `Result` error, not a stack overflow (the §9.20a DoS class, here at
// parse time).

import type {
  OpenFgaCondition,
  OpenFgaConditionParamType,
  OpenFgaJsonModel,
  OpenFgaRelationMetadata,
  OpenFgaRelationReference,
  OpenFgaTypeDefinition,
  OpenFgaTypeMetadata,
  OpenFgaUserset,
} from '@zanzibar-ts/model/openfga-model';
import { err, ok, type Result } from '#result.ts';
import { MAX_REWRITE_DEPTH, type ModelError } from '#model/build.ts';

type Parsed<T> = Result<T, ModelError>;

const fail = (path: string, detail: string): Parsed<never> =>
  err({ category: 'validation', message: `${path}: ${detail}` });

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// --- relation reference -------------------------------------------------------------------------------

interface MutableRef {
  type: string;
  relation?: string;
  wildcard?: Record<string, never>;
  condition?: string;
}

function parseRelationReference(v: unknown, path: string): Parsed<OpenFgaRelationReference> {
  if (!isRecord(v)) return fail(path, 'expected an object');
  if (typeof v.type !== 'string') return fail(path, '"type" must be a string');
  const ref: MutableRef = { type: v.type };
  if (v.relation !== undefined) {
    if (typeof v.relation !== 'string') return fail(path, '"relation" must be a string');
    ref.relation = v.relation;
  }
  if (v.wildcard !== undefined) {
    if (!isRecord(v.wildcard)) return fail(path, '"wildcard" must be an object');
    ref.wildcard = {};
  }
  if (v.condition !== undefined) {
    if (typeof v.condition !== 'string') return fail(path, '"condition" must be a string');
    ref.condition = v.condition;
  }
  return ok(ref);
}

// --- userset rewrite (untagged union, recursive) ------------------------------------------------------

function parseChildren(v: unknown, path: string, depth: number): Parsed<OpenFgaUserset[]> {
  if (!isRecord(v) || !Array.isArray(v.child)) return fail(path, 'expected a "child" array');
  const out: OpenFgaUserset[] = [];
  for (let i = 0; i < v.child.length; i++) {
    const child = parseUserset(v.child[i], `${path}.child[${i}]`, depth - 1);
    if (!child.ok) return child;
    out.push(child.value);
  }
  return ok(out);
}

export function parseUserset(v: unknown, path: string, depth: number): Parsed<OpenFgaUserset> {
  if (depth < 0) return fail(path, `rewrite nests deeper than ${MAX_REWRITE_DEPTH}`);
  if (!isRecord(v)) return fail(path, 'expected a userset object');

  if ('this' in v) return ok({ this: {} });

  if ('computedUserset' in v) {
    const cu = v.computedUserset;
    if (!isRecord(cu) || typeof cu.relation !== 'string') {
      return fail(path, 'computedUserset needs a string "relation"');
    }
    if (cu.object !== undefined) {
      if (typeof cu.object !== 'string') {
        return fail(path, 'computedUserset.object must be a string');
      }
      return ok({ computedUserset: { relation: cu.relation, object: cu.object } });
    }
    return ok({ computedUserset: { relation: cu.relation } });
  }

  if ('tupleToUserset' in v) {
    const ttu = v.tupleToUserset;
    if (!isRecord(ttu)) return fail(path, 'tupleToUserset must be an object');
    const { tupleset, computedUserset } = ttu;
    if (!isRecord(tupleset) || typeof tupleset.relation !== 'string') {
      return fail(path, 'tupleToUserset.tupleset needs a string "relation"');
    }
    if (!isRecord(computedUserset) || typeof computedUserset.relation !== 'string') {
      return fail(path, 'tupleToUserset.computedUserset needs a string "relation"');
    }
    return ok({
      tupleToUserset: {
        tupleset: { relation: tupleset.relation },
        computedUserset: { relation: computedUserset.relation },
      },
    });
  }

  if ('union' in v) {
    const children = parseChildren(v.union, `${path}.union`, depth);
    return children.ok ? ok({ union: { child: children.value } }) : children;
  }
  if ('intersection' in v) {
    const children = parseChildren(v.intersection, `${path}.intersection`, depth);
    return children.ok ? ok({ intersection: { child: children.value } }) : children;
  }
  if ('difference' in v) {
    const diff = v.difference;
    if (!isRecord(diff)) return fail(path, 'difference must be an object');
    const base = parseUserset(diff.base, `${path}.difference.base`, depth - 1);
    if (!base.ok) return base;
    const subtract = parseUserset(diff.subtract, `${path}.difference.subtract`, depth - 1);
    if (!subtract.ok) return subtract;
    return ok({ difference: { base: base.value, subtract: subtract.value } });
  }

  return fail(
    path,
    'not a recognized userset (this/computedUserset/tupleToUserset/union/intersection/difference)',
  );
}

// --- type definition + metadata -----------------------------------------------------------------------

function parseRelationMetadata(v: unknown, path: string): Parsed<OpenFgaRelationMetadata> {
  if (!isRecord(v)) return fail(path, 'expected an object');
  if (v.directly_related_user_types === undefined) return ok({});
  if (!Array.isArray(v.directly_related_user_types)) {
    return fail(path, '"directly_related_user_types" must be an array');
  }
  const refs: OpenFgaRelationReference[] = [];
  for (let i = 0; i < v.directly_related_user_types.length; i++) {
    const ref = parseRelationReference(
      v.directly_related_user_types[i],
      `${path}.directly_related_user_types[${i}]`,
    );
    if (!ref.ok) return ref;
    refs.push(ref.value);
  }
  return ok({ directly_related_user_types: refs });
}

function parseTypeMetadata(v: unknown, path: string): Parsed<OpenFgaTypeMetadata> {
  if (!isRecord(v)) return fail(path, 'metadata must be an object');
  if (v.relations === undefined) return ok({});
  if (!isRecord(v.relations)) return fail(`${path}.relations`, 'must be an object');
  const relations: Record<string, OpenFgaRelationMetadata> = {};
  for (const [name, meta] of Object.entries(v.relations)) {
    const parsed = parseRelationMetadata(meta, `${path}.relations.${name}`);
    if (!parsed.ok) return parsed;
    relations[name] = parsed.value;
  }
  return ok({ relations });
}

interface MutableTypeDef {
  type: string;
  relations?: Record<string, OpenFgaUserset>;
  metadata?: OpenFgaTypeMetadata;
}

function parseTypeDefinition(v: unknown, path: string): Parsed<OpenFgaTypeDefinition> {
  if (!isRecord(v)) return fail(path, 'expected an object');
  if (typeof v.type !== 'string') return fail(path, '"type" must be a string');
  const def: MutableTypeDef = { type: v.type };

  if (v.relations !== undefined) {
    if (!isRecord(v.relations)) return fail(`${path}.relations`, 'must be an object');
    const relations: Record<string, OpenFgaUserset> = {};
    for (const [name, rw] of Object.entries(v.relations)) {
      const parsed = parseUserset(rw, `${path}.relations.${name}`, MAX_REWRITE_DEPTH);
      if (!parsed.ok) return parsed;
      relations[name] = parsed.value;
    }
    def.relations = relations;
  }

  if (v.metadata !== undefined) {
    const meta = parseTypeMetadata(v.metadata, `${path}.metadata`);
    if (!meta.ok) return meta;
    def.metadata = meta.value;
  }
  return ok(def);
}

// --- conditions (§15) — name + expression + typed parameters (with nested generics) -------------------

function parseParamType(
  v: unknown,
  path: string,
  depth: number,
): Parsed<OpenFgaConditionParamType> {
  if (depth < 0) return fail(path, `parameter type nests deeper than ${MAX_REWRITE_DEPTH}`);
  if (!isRecord(v) || typeof v.type_name !== 'string') {
    return fail(path, 'a condition parameter needs a string "type_name"');
  }
  if (v.generic_types === undefined) return ok({ type_name: v.type_name });
  if (!Array.isArray(v.generic_types)) return fail(path, '"generic_types" must be an array');
  const generic: OpenFgaConditionParamType[] = [];
  for (let i = 0; i < v.generic_types.length; i++) {
    const g = parseParamType(v.generic_types[i], `${path}.generic_types[${i}]`, depth - 1);
    if (!g.ok) return g;
    generic.push(g.value);
  }
  return ok({ type_name: v.type_name, generic_types: generic });
}

function parseConditions(v: unknown, path: string): Parsed<Record<string, OpenFgaCondition>> {
  if (!isRecord(v)) return fail(path, 'conditions must be an object');
  const out: Record<string, OpenFgaCondition> = {};
  for (const [name, cond] of Object.entries(v)) {
    if (!isRecord(cond) || typeof cond.name !== 'string' || typeof cond.expression !== 'string') {
      return fail(`${path}.${name}`, 'a condition needs string "name" and "expression"');
    }
    if (cond.parameters === undefined) {
      out[name] = { name: cond.name, expression: cond.expression };
      continue;
    }
    if (!isRecord(cond.parameters)) return fail(`${path}.${name}.parameters`, 'must be an object');
    const parameters: Record<string, OpenFgaConditionParamType> = {};
    for (const [param, ptype] of Object.entries(cond.parameters)) {
      const parsed = parseParamType(
        ptype,
        `${path}.${name}.parameters.${param}`,
        MAX_REWRITE_DEPTH,
      );
      if (!parsed.ok) return parsed;
      parameters[param] = parsed.value;
    }
    out[name] = { name: cond.name, expression: cond.expression, parameters };
  }
  return ok(out);
}

// --- top level ----------------------------------------------------------------------------------------

interface MutableModel {
  schema_version: '1.1';
  type_definitions: OpenFgaTypeDefinition[];
  conditions?: Record<string, OpenFgaCondition>;
}

/** Parse untrusted JSON into a typed `OpenFgaJsonModel` (structural shape only; semantics ⇒ `buildModel`). */
export function parseOpenFgaModel(v: unknown): Result<OpenFgaJsonModel, ModelError> {
  if (!isRecord(v)) return fail('model', 'expected an object');
  if (v.schema_version !== '1.1') return fail('model', 'schema_version must be "1.1"');
  if (!Array.isArray(v.type_definitions)) return fail('model', 'type_definitions must be an array');

  const typeDefs: OpenFgaTypeDefinition[] = [];
  for (let i = 0; i < v.type_definitions.length; i++) {
    const def = parseTypeDefinition(v.type_definitions[i], `model.type_definitions[${i}]`);
    if (!def.ok) return def;
    typeDefs.push(def.value);
  }

  const model: MutableModel = { schema_version: '1.1', type_definitions: typeDefs };
  if (v.conditions !== undefined) {
    const conditions = parseConditions(v.conditions, 'model.conditions');
    if (!conditions.ok) return conditions;
    model.conditions = conditions.value;
  }
  return ok(model);
}
