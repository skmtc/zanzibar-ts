// Reference-driver: the brute-force oracle behind the uniform Driver interface (CHECKLIST §1.4).
// In-process, no network. Lives in conformance (no @zanzibar-ts/core import).

import type {
  CheckRequest,
  Driver,
  EngineResult,
  ExpandMode,
  ExpandRequest,
  ListObjectsRequest,
  ListUsersRequest,
} from '#driver/types.ts';
import type { ExpandTree, Tuple } from '#ir/types.ts';
import type { OpenFgaJsonModel } from '#ir/openfga-model.ts';
import {
  buildReferenceModel,
  check,
  expand,
  listObjects,
  listUsers,
  ReferenceEvalError,
  type ReferenceModel,
} from '#reference/evaluate.ts';
import { ReferenceStore } from '#reference/store.ts';

export class ReferenceDriver implements Driver {
  readonly name = 'reference';
  readonly expandMode: ExpandMode = 'structural';
  #model: ReferenceModel = new Map();
  readonly #store = new ReferenceStore();

  loadModel(model: OpenFgaJsonModel): Promise<void> {
    this.#model = buildReferenceModel(model);
    this.#store.reset();
    return Promise.resolve();
  }

  swapModel(model: OpenFgaJsonModel): Promise<void> {
    this.#model = buildReferenceModel(model); // keep the store — model evolution (matrix §8.8)
    return Promise.resolve();
  }

  writeTuples(tuples: readonly Tuple[]): Promise<void> {
    for (const tuple of tuples) this.#store.write(tuple);
    return Promise.resolve();
  }

  check(request: CheckRequest): Promise<EngineResult<boolean>> {
    return Promise.resolve(
      this.#guard(() =>
        check(
          { model: this.#model, store: this.#store },
          {
            object: request.object,
            relation: request.relation,
            subject: request.user,
          },
        ),
      ),
    );
  }

  expand(request: ExpandRequest): Promise<EngineResult<ExpandTree>> {
    return Promise.resolve(
      this.#guard(() => expand({ model: this.#model, store: this.#store }, request)),
    );
  }

  listObjects(request: ListObjectsRequest): Promise<EngineResult<readonly string[]>> {
    return Promise.resolve(
      this.#guard(() =>
        listObjects(
          { model: this.#model, store: this.#store },
          {
            subject: request.user,
            type: request.type,
            relation: request.relation,
          },
        ),
      ),
    );
  }

  listUsers(request: ListUsersRequest): Promise<EngineResult<readonly string[]>> {
    return Promise.resolve(
      this.#guard(() =>
        listUsers(
          { model: this.#model, store: this.#store },
          {
            object: request.object,
            relation: request.relation,
            userType: request.userType,
          },
        ),
      ),
    );
  }

  reset(): Promise<void> {
    this.#store.reset();
    this.#model = new Map();
    return Promise.resolve();
  }

  #guard<T>(compute: () => T): EngineResult<T> {
    try {
      return { ok: true, value: compute() };
    } catch (error) {
      if (error instanceof ReferenceEvalError) return { ok: false, error: error.category };
      throw error; // genuine bug, not an evaluation outcome
    }
  }
}
