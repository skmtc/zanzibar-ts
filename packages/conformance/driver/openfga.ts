// OpenFGA driver (CHECKLIST §1.3) — the canonical oracle, over the OpenFGA HTTP REST API via fetch
// (no SDK dependency). Fresh store per case (decision 01-strategy §7). Lives in conformance.
//
// expand() returns `unsupported` for now: OpenFGA's expand tree is shallow (non-recursive at computed
// usersets) and must be reconciled with our IR before structural comparison (Issues P2).

import type {
  CheckRequest,
  Driver,
  EngineResult,
  ExpandMode,
  ExpandRequest,
  ListObjectsRequest,
  ListUsersRequest,
  RequestContext,
} from '#driver/types.ts';
import type { ExpandTree, Tuple } from '#ir/types.ts';
import type { OpenFgaJsonModel } from '#ir/openfga-model.ts';
import type { ErrorCategory } from '#normalize/errors.ts';
import { match, P } from 'ts-pattern';
import { sortUnique } from '#normalize/order.ts';
import { OPENFGA_URL } from '#run/oracles-enabled.ts';

class OpenFgaError extends Error {
  readonly category: ErrorCategory;
  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.name = 'OpenFgaError';
    this.category = category;
  }
}

function readId(data: unknown): string {
  return match(data)
    .with({ id: P.string }, ({ id }) => id)
    .otherwise(() => {
      throw new OpenFgaError('internal', 'createStore response missing string id');
    });
}

function readModelId(data: unknown): string {
  return match(data)
    .with(
      { authorization_model_id: P.string },
      ({ authorization_model_id }) => authorization_model_id,
    )
    .otherwise(() => {
      throw new OpenFgaError('internal', 'response missing authorization_model_id');
    });
}

function readAllowed(data: unknown): boolean {
  return match(data)
    .with({ allowed: true }, () => true)
    .otherwise(() => false);
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function readObjects(data: unknown): readonly string[] {
  return match(data)
    .with({ objects: P.array(P.string) }, ({ objects }) => objects)
    .otherwise(() => []);
}

/** Split an `object` string (`document:readme`) into OpenFGA's `{type,id}` shape for the ListUsers request. */
function splitObject(object: string): { type: string; id: string } {
  const i = object.indexOf(':');
  return i < 0 ? { type: object, id: '' } : { type: object.slice(0, i), id: object.slice(i + 1) };
}

/** Extract CONCRETE users (`{object:{type,id}}`) from an OpenFGA ListUsers response, serialized `type:id`.
 * Userset (`{userset}`) and wildcard (`{wildcard}`) results are ignored — out of listUsers' v1 scope (§14,
 * docs/12); the differential fences models that would produce them. */
function readUsers(data: unknown): string[] {
  const users = match(data)
    .with({ users: P.array(P._) }, ({ users }) => users)
    .otherwise(() => []);
  const out: string[] = [];
  for (const u of users) {
    const concrete = match(u)
      .with(
        { object: { type: P.string, id: P.string } },
        ({ object }) => `${object.type}:${object.id}`,
      )
      .otherwise(() => undefined);
    if (concrete !== undefined) out.push(concrete);
  }
  return out;
}

function readError(data: unknown): { code: string; message: string } {
  return {
    code: match(data)
      .with({ code: P.string }, ({ code }) => code)
      .otherwise(() => ''),
    message: match(data)
      .with({ message: P.string }, ({ message }) => message)
      .otherwise(() => ''),
  };
}

function categorize(code: string, message: string): ErrorCategory {
  const text = `${code} ${message}`.toLowerCase();
  return (
    match(text)
      // §15: a failed condition evaluation (missing param / type error). MUST precede the rules below — OpenFGA
      // returns code `validation_error` and a message mentioning "relationship"/"tuple", so 'condition' must win.
      .with(
        P.when((t: string) => t.includes('condition')),
        (): ErrorCategory => 'condition_error',
      )
      .with(
        P.when((t: string) => t.includes('relation')),
        (): ErrorCategory => 'relation_not_found',
      )
      .with(
        P.when((t: string) => t.includes('type')),
        (): ErrorCategory => 'type_not_found',
      )
      .with(
        P.when((t: string) => t.includes('tuple')),
        (): ErrorCategory => 'invalid_tuple',
      )
      .with(
        P.when((t: string) => t.includes('valid')),
        (): ErrorCategory => 'validation',
      )
      .otherwise((): ErrorCategory => 'internal')
  );
}

/** A write/check tuple key, carrying its condition (§15) when present — OpenFGA's `condition: {name, context}`. */
function tupleKey(t: Tuple): Record<string, unknown> {
  const key: Record<string, unknown> = { user: t.user, relation: t.relation, object: t.object };
  if (t.condition !== undefined) {
    key.condition = { name: t.condition.name, context: t.condition.context ?? {} };
  }
  return key;
}

/** Add the §15 `context` + `contextual_tuples` fields to a request body when the request carries them. */
function applyContext(body: Record<string, unknown>, request: RequestContext): void {
  if (request.context !== undefined) body.context = request.context;
  if (request.contextualTuples !== undefined && request.contextualTuples.length > 0) {
    body.contextual_tuples = { tuple_keys: request.contextualTuples.map(tupleKey) };
  }
}

// --- expand tree mapping: OpenFGA UsersetTree → our shallow ExpandTree (drops `name`) -----------

/** Read a property off an unknown object without `any`/`as` (Reflect.get returns any → unknown). */
function prop(value: unknown, key: string): unknown {
  if (typeof value === 'object' && value !== null) return Reflect.get(value, key);
  return undefined;
}

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

function mapExpandTree(response: unknown): ExpandTree {
  return mapNode(prop(prop(response, 'tree'), 'root'));
}

function mapNode(node: unknown): ExpandTree {
  return match(node)
    .with(
      { union: P.select() },
      (union): ExpandTree => ({
        kind: 'union',
        children: mapNodes(prop(union, 'nodes')),
      }),
    )
    .with(
      { intersection: P.select() },
      (inter): ExpandTree => ({
        kind: 'intersection',
        children: mapNodes(prop(inter, 'nodes')),
      }),
    )
    .with(
      { difference: P.select() },
      (diff): ExpandTree => ({
        kind: 'exclusion',
        base: mapNode(prop(diff, 'base')),
        subtract: mapNode(prop(diff, 'subtract')),
      }),
    )
    .with({ leaf: P.select() }, (leaf): ExpandTree => mapLeaf(leaf))
    .otherwise((): ExpandTree => {
      throw new OpenFgaError('internal', 'unrecognized expand node');
    });
}

function mapNodes(value: unknown): ExpandTree[] {
  return Array.isArray(value) ? value.map(mapNode) : [];
}

function mapLeaf(leaf: unknown): ExpandTree {
  return match(leaf)
    .with(
      { users: P.select() },
      (users): ExpandTree => ({
        kind: 'leaf-users',
        users: readStringArray(prop(users, 'users')),
      }),
    )
    .with(
      { computed: P.select() },
      (computed): ExpandTree => ({
        kind: 'leaf-computed',
        userset: asString(prop(computed, 'userset')),
      }),
    )
    .with(
      { tupleToUserset: P.select() },
      (ttu): ExpandTree => ({
        kind: 'leaf-ttu',
        tupleset: asString(prop(ttu, 'tupleset')),
        computed: asString(prop(ttu, 'computed')),
      }),
    )
    .otherwise((): ExpandTree => ({ kind: 'leaf-users', users: [] }));
}

export class OpenFgaDriver implements Driver {
  readonly name = 'openfga';
  readonly expandMode: ExpandMode = 'structural';
  readonly #apiUrl: string;
  #storeId: string | undefined;
  #modelId: string | undefined;
  readonly #written = new Set<string>();

  constructor(apiUrl: string = OPENFGA_URL) {
    this.#apiUrl = apiUrl;
  }

  async loadModel(model: OpenFgaJsonModel): Promise<void> {
    await this.#deleteStore();
    this.#written.clear();
    const store = await this.#post('/stores', { name: `case-${crypto.randomUUID()}` });
    this.#storeId = readId(store);
    const created = await this.#post(`/stores/${this.#storeId}/authorization-models`, model);
    this.#modelId = readModelId(created);
  }

  /** Model evolution (matrix §8.8): a NEW authorization-model version in the SAME store, so the stored
   * tuples persist and checks against the new model ignore those orphaned by narrowed type restrictions —
   * exactly OpenFGA's documented behaviour. */
  async swapModel(model: OpenFgaJsonModel): Promise<void> {
    if (this.#storeId === undefined) {
      throw new OpenFgaError('internal', 'swapModel before loadModel');
    }
    const created = await this.#post(`/stores/${this.#storeId}/authorization-models`, model);
    this.#modelId = readModelId(created);
  }

  /**
   * Does OpenFGA — the canonical model authority (Key Decision #1) — accept this model? The fuzz lanes
   * (§8.2) use this to keep the GENERATED common core within what the canonical engine will ingest: a model
   * OpenFGA rejects (notably its conservative "potential loop" static check, which fires on some acyclic
   * computed-userset chains the other engines accept) is OUT OF SCOPE, not a divergence. A model-validation
   * rejection comes back `{ ok: false }` with a non-`internal` category; infra failures stay `internal` (or
   * throw), so the caller can skip the former while still failing loudly on the latter.
   */
  accepts(model: OpenFgaJsonModel): Promise<EngineResult<void>> {
    return this.#guard(() => this.loadModel(model));
  }

  async writeTuples(tuples: readonly Tuple[]): Promise<void> {
    const { storeId, modelId } = this.#require();
    const fresh = tuples.filter((t) => {
      const key = `${t.object}#${t.relation}@${t.user}`;
      if (this.#written.has(key)) return false; // cross-call idempotency (OpenFGA rejects dupes)
      this.#written.add(key);
      return true;
    });
    if (fresh.length === 0) return;
    await this.#post(`/stores/${storeId}/write`, {
      authorization_model_id: modelId,
      writes: { tuple_keys: fresh.map(tupleKey) },
    });
  }

  check(request: CheckRequest): Promise<EngineResult<boolean>> {
    return this.#guard(async () => {
      const { storeId, modelId } = this.#require();
      const body: Record<string, unknown> = {
        authorization_model_id: modelId,
        tuple_key: tupleKey({
          object: request.object,
          relation: request.relation,
          user: request.user,
        }),
      };
      applyContext(body, request);
      const res = await this.#post(`/stores/${storeId}/check`, body);
      return readAllowed(res);
    });
  }

  expand(request: ExpandRequest): Promise<EngineResult<ExpandTree>> {
    return this.#guard(async () => {
      const { storeId, modelId } = this.#require();
      const res = await this.#post(`/stores/${storeId}/expand`, {
        authorization_model_id: modelId,
        tuple_key: { object: request.object, relation: request.relation },
      });
      return mapExpandTree(res);
    });
  }

  listObjects(request: ListObjectsRequest): Promise<EngineResult<readonly string[]>> {
    return this.#guard(async () => {
      const { storeId, modelId } = this.#require();
      const body: Record<string, unknown> = {
        authorization_model_id: modelId,
        user: request.user,
        relation: request.relation,
        type: request.type,
      };
      applyContext(body, request);
      const res = await this.#post(`/stores/${storeId}/list-objects`, body);
      return sortUnique(readObjects(res));
    });
  }

  listUsers(request: ListUsersRequest): Promise<EngineResult<readonly string[]>> {
    return this.#guard(async () => {
      const { storeId, modelId } = this.#require();
      const body: Record<string, unknown> = {
        authorization_model_id: modelId,
        object: splitObject(request.object),
        relation: request.relation,
        user_filters: [{ type: request.userType }],
      };
      applyContext(body, request);
      const res = await this.#post(`/stores/${storeId}/list-users`, body);
      return sortUnique(readUsers(res));
    });
  }

  async reset(): Promise<void> {
    await this.#deleteStore();
    this.#modelId = undefined;
    this.#written.clear();
  }

  #require(): { storeId: string; modelId: string } {
    if (this.#storeId === undefined || this.#modelId === undefined) {
      throw new OpenFgaError('internal', 'loadModel must be called before use');
    }
    return { storeId: this.#storeId, modelId: this.#modelId };
  }

  async #deleteStore(): Promise<void> {
    if (this.#storeId === undefined) return;
    await fetch(`${this.#apiUrl}/stores/${this.#storeId}`, { method: 'DELETE' });
    this.#storeId = undefined;
  }

  async #guard<T>(compute: () => Promise<T>): Promise<EngineResult<T>> {
    try {
      return { ok: true, value: await compute() };
    } catch (error) {
      if (error instanceof OpenFgaError) return { ok: false, error: error.category };
      throw error;
    }
  }

  async #post(path: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${this.#apiUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const { code, message } = readError(data);
      throw new OpenFgaError(categorize(code, message), message || `HTTP ${res.status}`);
    }
    return data;
  }
}
