// Error taxonomy (CHECKLIST §0.4 / G2). Each engine's raw error is normalized to one category so the
// tri-state `error` is comparable across engines. Lives in the neutral `@zanzibar-ts/model` package so both
// `@zanzibar-ts/core` (which re-derives categories independently) and `@zanzibar-ts/conformance` (which the drivers
// map into) share the closed enum without core importing conformance (honest-oracle boundary).
//
// Categories mirror OpenFGA's observable error surface (the canonical engine).

/** The closed set of normalized error categories, mirroring OpenFGA's observable error surface. */
export type ErrorCategory =
  | 'validation' // malformed model / request rejected before evaluation
  | 'type_not_found' // referenced object/subject type not in the model
  | 'relation_not_found' // referenced relation not defined on the type
  | 'invalid_tuple' // tuple is structurally invalid or written to a non-assignable relation
  | 'max_depth_exceeded' // resolution exceeded the depth cap
  | 'cycle_detected' // resolution hit a model/data cycle
  | 'unsupported' // construct outside the common core for this engine (fence signal)
  | 'condition_error' // a CEL condition failed to evaluate (§15: missing/invalid param, type error, div-by-zero)
  | 'internal'; // anything else — an unmapped engine failure (should trend to zero)

/** Every {@link ErrorCategory} value, in declaration order — for exhaustiveness checks and iteration. */
export const ERROR_CATEGORIES: readonly ErrorCategory[] = [
  'validation',
  'type_not_found',
  'relation_not_found',
  'invalid_tuple',
  'max_depth_exceeded',
  'cycle_detected',
  'unsupported',
  'condition_error',
  'internal',
];
