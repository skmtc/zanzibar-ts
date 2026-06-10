// OpenFGA JSON authorization model (schema 1.1). The type definitions now live in the neutral
// `@zts/model` package so `@zts/core` and `@zts/conformance` share one structural vocabulary without
// the engine depending on conformance (honest-oracle boundary). This module re-exports them so the
// existing `@/ir/openfga-model.ts` import sites and the `@zts/conformance/ir/openfga-model` public
// export remain stable.

export type {
  OpenFgaComputedUserset,
  OpenFgaCondition,
  OpenFgaDifference,
  OpenFgaIntersection,
  OpenFgaJsonModel,
  OpenFgaRelationMetadata,
  OpenFgaRelationReference,
  OpenFgaThis,
  OpenFgaTupleToUserset,
  OpenFgaTypeDefinition,
  OpenFgaTypeMetadata,
  OpenFgaUnion,
  OpenFgaUserset,
} from '@zts/model/openfga-model';
