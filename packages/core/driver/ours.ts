// The ours-driver (CHECKLIST §3.7): a thin adapter from `@zanzibar-ts/core`'s engine to the conformance
// `Driver` interface. This is the SINGLE allowed `core → conformance` bridge (architecture invariant);
// the engine itself stays conformance-agnostic. The runner drives {reference, openfga, ours} through
// this to reach three-way agreement.
//
// Mapping is mechanical: conformance's `Tuple.user` is the engine's `subject`; the engine's `Outcome<T>`
// is structurally the driver's `EngineResult<T>` (both `{ok,value}|{ok:false,error:ErrorCategory}`).

import type {
  CheckRequest,
  Driver,
  EngineResult,
  ExpandMode,
  ExpandRequest,
  ListObjectsRequest,
  ListUsersRequest,
} from '@zanzibar-ts/conformance/driver/types';
import type { Tuple } from '@zanzibar-ts/conformance/ir/types';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import type { ExpandTree } from '@zanzibar-ts/model/expand-tree';
import type { ErrorCategory } from '@zanzibar-ts/model/errors';
import { buildModel } from '#model/build.ts';
import { createEngine, type Engine, type Outcome, type TupleInput } from '#engine.ts';
import { MemoryStore } from '#store/memory.ts';

/** Map a conformance IR tuple → the engine's string-form input, carrying its condition (§15). */
function toTupleInput(t: Tuple): TupleInput {
  return { object: t.object, relation: t.relation, subject: t.user, condition: t.condition };
}

export class OursDriver implements Driver {
  readonly name = 'ours';
  readonly expandMode: ExpandMode = 'structural';
  #engine: Engine | undefined;
  #buildError: ErrorCategory | undefined;
  // Held so a mid-case `swapModel` can rebuild the engine over the SAME tuples (model evolution).
  #store = new MemoryStore();

  loadModel(model: OpenFgaJsonModel): Promise<void> {
    this.#store = new MemoryStore(); // fresh per case
    this.#apply(model);
    return Promise.resolve();
  }

  swapModel(model: OpenFgaJsonModel): Promise<void> {
    this.#apply(model); // reuse the existing store — model evolution (matrix §8.8)
    return Promise.resolve();
  }

  #apply(model: OpenFgaJsonModel): void {
    const built = buildModel(model);
    if (built.ok) {
      this.#engine = createEngine(built.value, { store: this.#store });
      this.#buildError = undefined;
    } else {
      this.#engine = undefined;
      this.#buildError = built.error.category;
    }
  }

  async writeTuples(tuples: readonly Tuple[]): Promise<void> {
    if (this.#engine === undefined) return;
    // The engine's write returns a consistency token (§11); the driver interface is token-agnostic, so discard.
    await this.#engine.write(tuples.map(toTupleInput));
  }

  check(request: CheckRequest): Promise<EngineResult<boolean>> {
    return this.#run((e) =>
      e.check({
        object: request.object,
        relation: request.relation,
        subject: request.user,
        context: request.context,
        contextualTuples: request.contextualTuples?.map(toTupleInput),
      }),
    );
  }

  expand(request: ExpandRequest): Promise<EngineResult<ExpandTree>> {
    return this.#run((e) => e.expand({ object: request.object, relation: request.relation }));
  }

  listObjects(request: ListObjectsRequest): Promise<EngineResult<readonly string[]>> {
    return this.#run((e) =>
      e.listObjects({
        subject: request.user,
        type: request.type,
        relation: request.relation,
        context: request.context,
        contextualTuples: request.contextualTuples?.map(toTupleInput),
      }),
    );
  }

  listUsers(request: ListUsersRequest): Promise<EngineResult<readonly string[]>> {
    return this.#run((e) =>
      e.listUsers({
        object: request.object,
        relation: request.relation,
        userType: request.userType,
        context: request.context,
        contextualTuples: request.contextualTuples?.map(toTupleInput),
      }),
    );
  }

  reset(): Promise<void> {
    this.#engine = undefined;
    this.#buildError = undefined;
    return Promise.resolve();
  }

  #run<T>(call: (engine: Engine) => Promise<Outcome<T>>): Promise<EngineResult<T>> {
    if (this.#engine === undefined) {
      return Promise.resolve({ ok: false, error: this.#buildError ?? 'validation' });
    }
    return call(this.#engine);
  }
}
