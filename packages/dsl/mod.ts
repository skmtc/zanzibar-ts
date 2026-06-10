/**
 * `@zanzibar-ts/dsl` — an **opt-in** bridge from OpenFGA's DSL text to a `@zanzibar-ts/core` model, for teams migrating
 * an existing OpenFGA authorization model. It wraps `@openfga/syntax-transformer` to lower DSL → the
 * OpenFGA JSON model, then runs `@zanzibar-ts/core`'s `buildModel` so all the same validation holds.
 *
 * It is a **separate package on purpose**: the syntax-transformer (and its OpenFGA SDK dependency) is large
 * and is NEVER pulled into the `@zanzibar-ts/core` bundle. Reach for this only at authoring/build time, or once to
 * port a model; author new models with the typed `defineModel` builder (`@zanzibar-ts/core/model`) instead.
 *
 * @example Lower an OpenFGA DSL model and run a check
 * ```ts
 * import { deepStrictEqual as assertEquals } from 'node:assert/strict';
 * import { modelFromDsl } from '@zanzibar-ts/dsl';
 * import { createEngine } from '@zanzibar-ts/core';
 *
 * const model = modelFromDsl(`
 *   model
 *     schema 1.1
 *   type user
 *   type group
 *     relations
 *       define member: [user, group#member]
 *   type document
 *     relations
 *       define viewer: [user, group#member]
 * `);
 *
 * const engine = createEngine(model);
 * await engine.write([
 *   { object: 'group:eng', relation: 'member', subject: 'user:anne' },
 *   { object: 'document:readme', relation: 'viewer', subject: 'group:eng#member' },
 * ]);
 * assertEquals(
 *   await engine.check({ object: 'document:readme', relation: 'viewer', subject: 'user:anne' }),
 *   { ok: true, value: true },
 * );
 * ```
 *
 * @module
 */

import * as syntaxTransformer from '@openfga/syntax-transformer';
// `@openfga/syntax-transformer@0.2.1` has an UNDECLARED runtime dependency on `@openfga/sdk` — it does
// `require('@openfga/sdk/dist/utils')` internally but lists the SDK in neither its `dependencies` nor its
// `peerDependencies` (an upstream packaging bug). This side-effect import pulls `@openfga/sdk` into THIS
// package's dependency closure so `@zanzibar-ts/dsl` installs and runs standalone — without it, a fresh consumer's
// first `modelFromDsl`/`dslToJson` call throws `Cannot find module '@openfga/sdk/dist/utils'`.
import '@openfga/sdk';
import type { OpenFgaJsonModel } from '@zanzibar-ts/model/openfga-model';
import type { ErrorCategory } from '@zanzibar-ts/model/errors';
import { buildModel } from '@zanzibar-ts/core/model/build';
import type { Model } from '@zanzibar-ts/core/model/types';

/** Thrown when DSL text cannot be turned into a valid model — either it does not parse (`category:
 * 'syntax'`) or it parses but `buildModel` rejects it (carrying that `buildModel` error category). A setup
 * fault, mirroring `defineModel`'s `ModelDefinitionError`. */
export class DslError extends Error {
  /** `'syntax'` for a DSL parse failure, else the underlying `buildModel` {@link ErrorCategory}. */
  readonly category: ErrorCategory | 'syntax';
  /** Construct the error.
   * @param category `'syntax'` or the `buildModel` category. @param message The rejection reason. */
  constructor(category: ErrorCategory | 'syntax', message: string) {
    super(message);
    this.name = 'DslError';
    this.category = category;
  }
}

/**
 * Lower OpenFGA DSL text to the OpenFGA JSON authorization-model shape (the input to `buildModel`).
 *
 * The transformer's own types are looser than ours; we round-trip through JSON to plain data and land it in
 * the strict {@link OpenFgaJsonModel} type (no `as`). This does NOT validate semantics — pass the result to
 * `buildModel` (or use {@link modelFromDsl}, which does both).
 *
 * @param dsl OpenFGA DSL text (a `model … schema 1.1 …` block).
 * @returns The equivalent {@link OpenFgaJsonModel}.
 * @throws {DslError} (`category: 'syntax'`) if the DSL does not parse.
 */
export function dslToJson(dsl: string): OpenFgaJsonModel {
  try {
    const json: OpenFgaJsonModel = JSON.parse(
      JSON.stringify(syntaxTransformer.transformer.transformDSLToJSONObject(dsl)),
    );
    return json;
  } catch (e) {
    throw new DslError('syntax', e instanceof Error ? e.message : String(e));
  }
}

/**
 * Lower OpenFGA DSL text and validate it into a `@zanzibar-ts/core` {@link Model}, ready for `createEngine`.
 *
 * Equivalent to `buildModel(dslToJson(dsl))`, but throws on failure (a setup fault) instead of returning a
 * `Result` — a DSL string is authored input, so an invalid one is a fault to surface eagerly.
 *
 * @param dsl OpenFGA DSL text.
 * @returns A validated {@link Model} (string-typed; pass to `createEngine`).
 * @throws {DslError} if the DSL does not parse (`category: 'syntax'`) or `buildModel` rejects it.
 */
export function modelFromDsl(dsl: string): Model {
  const built = buildModel(dslToJson(dsl));
  if (!built.ok) throw new DslError(built.error.category, built.error.message);
  return built.value;
}
