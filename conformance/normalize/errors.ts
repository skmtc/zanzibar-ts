// Error taxonomy (CHECKLIST §0.4 / G2). Each engine's raw error is normalized to one category so the
// tri-state `error` is comparable across engines. The mapping logic (raw message/code → category)
// lands in Phase 1 per driver; this module is the closed enum the driver interface depends on.
//
// Categories mirror OpenFGA's observable error surface (the canonical engine).

export type ErrorCategory =
  | 'validation' // malformed model / request rejected before evaluation
  | 'type_not_found' // referenced object/subject type not in the model
  | 'relation_not_found' // referenced relation not defined on the type
  | 'invalid_tuple' // tuple is structurally invalid or written to a non-assignable relation
  | 'max_depth_exceeded' // resolution exceeded the depth cap
  | 'cycle_detected' // resolution hit a model/data cycle
  | 'unsupported' // construct outside the common core for this engine (fence signal)
  | 'internal'; // anything else — an unmapped engine failure (should trend to zero)

export const ERROR_CATEGORIES: readonly ErrorCategory[] = [
  'validation',
  'type_not_found',
  'relation_not_found',
  'invalid_tuple',
  'max_depth_exceeded',
  'cycle_detected',
  'unsupported',
  'internal',
];
