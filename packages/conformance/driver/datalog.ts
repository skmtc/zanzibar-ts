// Datalog-driver: the stratified bottom-up relational oracle behind the uniform Driver interface
// (CHECKLIST §8.4). In-process, no network. Lives in conformance (no @zanzibar-ts/core import). Expand is
// `flattened` (like SpiceDB) — the bottom-up evaluator materializes a resolved SET, not OpenFGA's
// shallow pointer tree, so it corroborates check + listObjects (the portable signals) and the runner
// skips expand-tree comparison for flattened-mode drivers.

import type {
  CheckRequest,
  Driver,
  EngineResult,
  ExpandMode,
  ExpandRequest,
  ListObjectsRequest,
} from '#driver/types.ts';
import type { ExpandTree, Tuple } from '#ir/types.ts';
import type { OpenFgaJsonModel } from '#ir/openfga-model.ts';
import { DatalogEvalError, DatalogProgram } from '#oracle-datalog/program.ts';

export class DatalogDriver implements Driver {
  readonly name = 'datalog';
  readonly expandMode: ExpandMode = 'flattened';
  readonly #program = new DatalogProgram();

  loadModel(model: OpenFgaJsonModel): Promise<void> {
    this.#program.loadModel(model);
    return Promise.resolve();
  }

  swapModel(model: OpenFgaJsonModel): Promise<void> {
    this.#program.swapModel(model); // keep the EDB — model evolution (matrix §8.8)
    return Promise.resolve();
  }

  writeTuples(tuples: readonly Tuple[]): Promise<void> {
    this.#program.writeTuples(tuples);
    return Promise.resolve();
  }

  check(request: CheckRequest): Promise<EngineResult<boolean>> {
    return Promise.resolve(
      this.#guard(() => this.#program.check(request.object, request.relation, request.user)),
    );
  }

  expand(request: ExpandRequest): Promise<EngineResult<ExpandTree>> {
    return Promise.resolve(
      this.#guard(
        (): ExpandTree => ({
          kind: 'leaf-users',
          users: this.#program.expandUsers(request.object, request.relation),
        }),
      ),
    );
  }

  listObjects(request: ListObjectsRequest): Promise<EngineResult<readonly string[]>> {
    return Promise.resolve(
      this.#guard(() => this.#program.listObjects(request.type, request.relation, request.user)),
    );
  }

  reset(): Promise<void> {
    this.#program.reset();
    return Promise.resolve();
  }

  #guard<T>(compute: () => T): EngineResult<T> {
    try {
      return { ok: true, value: compute() };
    } catch (error) {
      if (error instanceof DatalogEvalError) return { ok: false, error: error.category };
      throw error; // genuine bug, not an evaluation outcome
    }
  }
}
