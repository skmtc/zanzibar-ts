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
} from '@/driver/types.ts';
import type { ExpandTree, Tuple } from '@/ir/types.ts';
import type { OpenFgaJsonModel } from '@/ir/openfga-model.ts';
import type { ErrorCategory } from '@/normalize/errors.ts';
import { sortUnique } from '@/normalize/order.ts';
import { OPENFGA_URL } from '@/run/oracles-enabled.ts';

class OpenFgaError extends Error {
  readonly category: ErrorCategory;
  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.name = 'OpenFgaError';
    this.category = category;
  }
}

function readId(data: unknown): string {
  if (typeof data === 'object' && data !== null && 'id' in data && typeof data.id === 'string') {
    return data.id;
  }
  throw new OpenFgaError('internal', 'createStore response missing string id');
}

function readModelId(data: unknown): string {
  if (
    typeof data === 'object' && data !== null && 'authorization_model_id' in data &&
    typeof data.authorization_model_id === 'string'
  ) {
    return data.authorization_model_id;
  }
  throw new OpenFgaError('internal', 'response missing authorization_model_id');
}

function readAllowed(data: unknown): boolean {
  return typeof data === 'object' && data !== null && 'allowed' in data &&
    data.allowed === true;
}

function readObjects(data: unknown): readonly string[] {
  if (
    typeof data === 'object' && data !== null && 'objects' in data && Array.isArray(data.objects)
  ) {
    return data.objects.filter((o): o is string => typeof o === 'string');
  }
  return [];
}

function readError(data: unknown): { code: string; message: string } {
  let code = '';
  let message = '';
  if (typeof data === 'object' && data !== null) {
    if ('code' in data && typeof data.code === 'string') code = data.code;
    if ('message' in data && typeof data.message === 'string') message = data.message;
  }
  return { code, message };
}

function categorize(code: string, message: string): ErrorCategory {
  const text = `${code} ${message}`.toLowerCase();
  if (text.includes('relation')) return 'relation_not_found';
  if (text.includes('type')) return 'type_not_found';
  if (text.includes('tuple')) return 'invalid_tuple';
  if (text.includes('valid')) return 'validation';
  return 'internal';
}

const tupleKey = (t: Tuple): { user: string; relation: string; object: string } => ({
  user: t.user,
  relation: t.relation,
  object: t.object,
});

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
  const union = prop(node, 'union');
  if (union !== undefined) return { kind: 'union', children: mapNodes(prop(union, 'nodes')) };
  const intersection = prop(node, 'intersection');
  if (intersection !== undefined) {
    return { kind: 'intersection', children: mapNodes(prop(intersection, 'nodes')) };
  }
  const difference = prop(node, 'difference');
  if (difference !== undefined) {
    return {
      kind: 'exclusion',
      base: mapNode(prop(difference, 'base')),
      subtract: mapNode(prop(difference, 'subtract')),
    };
  }
  const leaf = prop(node, 'leaf');
  if (leaf !== undefined) return mapLeaf(leaf);
  throw new OpenFgaError('internal', 'unrecognized expand node');
}

function mapNodes(value: unknown): ExpandTree[] {
  return Array.isArray(value) ? value.map(mapNode) : [];
}

function mapLeaf(leaf: unknown): ExpandTree {
  const users = prop(leaf, 'users');
  if (users !== undefined) {
    const list = prop(users, 'users');
    const arr = Array.isArray(list) ? list.filter((u): u is string => typeof u === 'string') : [];
    return { kind: 'leaf-users', users: arr };
  }
  const computed = prop(leaf, 'computed');
  if (computed !== undefined) {
    return { kind: 'leaf-computed', userset: asString(prop(computed, 'userset')) };
  }
  const ttu = prop(leaf, 'tupleToUserset');
  if (ttu !== undefined) {
    return {
      kind: 'leaf-ttu',
      tupleset: asString(prop(ttu, 'tupleset')),
      computed: asString(prop(ttu, 'computed')),
    };
  }
  return { kind: 'leaf-users', users: [] }; // empty leaf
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
      const res = await this.#post(`/stores/${storeId}/check`, {
        authorization_model_id: modelId,
        tuple_key: tupleKey({
          object: request.object,
          relation: request.relation,
          user: request.user,
        }),
      });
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
      const res = await this.#post(`/stores/${storeId}/list-objects`, {
        authorization_model_id: modelId,
        user: request.user,
        relation: request.relation,
        type: request.type,
      });
      return sortUnique(readObjects(res));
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
