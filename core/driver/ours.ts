// The ours-driver (CHECKLIST §3.7): a thin adapter from `@zts/core`'s engine to the conformance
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
} from '@zts/conformance/driver/types';
import type { Tuple } from '@zts/conformance/ir/types';
import type { OpenFgaJsonModel } from '@zts/model/openfga-model';
import type { ExpandTree } from '@zts/model/expand-tree';
import type { ErrorCategory } from '@zts/model/errors';
import { buildModel } from '@/model/build.ts';
import { createEngine, type Engine, type Outcome } from '@/engine.ts';

export class OursDriver implements Driver {
  readonly name = 'ours';
  readonly expandMode: ExpandMode = 'structural';
  #engine: Engine | undefined;
  #buildError: ErrorCategory | undefined;

  loadModel(model: OpenFgaJsonModel): Promise<void> {
    const built = buildModel(model);
    if (built.ok) {
      this.#engine = createEngine(built.value);
      this.#buildError = undefined;
    } else {
      this.#engine = undefined;
      this.#buildError = built.error.category;
    }
    return Promise.resolve();
  }

  writeTuples(tuples: readonly Tuple[]): Promise<void> {
    if (this.#engine === undefined) return Promise.resolve();
    return this.#engine.write(
      tuples.map((t) => ({ object: t.object, relation: t.relation, subject: t.user })),
    );
  }

  check(request: CheckRequest): Promise<EngineResult<boolean>> {
    return this.#run((e) =>
      e.check({ object: request.object, relation: request.relation, subject: request.user })
    );
  }

  expand(request: ExpandRequest): Promise<EngineResult<ExpandTree>> {
    return this.#run((e) => e.expand({ object: request.object, relation: request.relation }));
  }

  listObjects(request: ListObjectsRequest): Promise<EngineResult<readonly string[]>> {
    return this.#run((e) =>
      e.listObjects({ subject: request.user, type: request.type, relation: request.relation })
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
