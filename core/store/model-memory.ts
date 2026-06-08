// In-memory `ModelStore` (CHECKLIST §12.1). Holds typed `OpenFgaJsonModel` objects directly — NO serialization
// at this layer, so it sidesteps JSON re-hydration entirely and serves as the contract reference + the
// differential's left-hand side (the D1 impl, which DOES serialize to TEXT, must match it). Versions are kept
// in insertion order; the id is a monotonic zero-padded sequence (`formatModelId`), so newest == last.

import type { OpenFgaJsonModel } from '@zts/model/openfga-model';
import { formatModelId, type ModelStore, type StoredModel } from '@/store/model-types.ts';

export class MemoryModelStore implements ModelStore {
  readonly #versions: StoredModel[] = [];
  #seq = 0;

  put(model: OpenFgaJsonModel): Promise<string> {
    const id = formatModelId(++this.#seq);
    this.#versions.push({ id, model });
    return Promise.resolve(id);
  }

  get(id: string): Promise<OpenFgaJsonModel | undefined> {
    return Promise.resolve(this.#versions.find((v) => v.id === id)?.model);
  }

  latest(): Promise<StoredModel | undefined> {
    return Promise.resolve(this.#versions.at(-1));
  }

  list(): Promise<readonly string[]> {
    // newest first
    return Promise.resolve(this.#versions.map((v) => v.id).reverse());
  }

  reset(): Promise<void> {
    this.#versions.length = 0;
    this.#seq = 0;
    return Promise.resolve();
  }
}
