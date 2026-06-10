// The canonical Expand userset tree — shared OUTPUT vocabulary, mirroring OpenFGA's `Expand`
// UsersetTree. Lives in the neutral `@zanzibar-ts/model` package (like the input model JSON) so the engine
// and the oracle harness independently CONSTRUCT the same shape and can be compared, without the
// engine depending on conformance (honest-oracle boundary: sharing a structural type ≠ sharing logic).
//
// SHALLOW — a single level of the queried `object#relation`. Computed usersets and TTUs are pointer
// LEAVES (not recursed), exactly as OpenFGA returns them (verified against the live server,
// 2026-06-04). Canonicalization (sort set-node children, sort leaf users; exclusion stays ordered)
// lives in `conformance/normalize/expand.ts`. docs/03 §5.

/** One shallow level of an Expand userset tree: a set node (union/intersection/exclusion) or a
 * pointer leaf (`this` subjects, a computed userset, or a TTU), mirroring OpenFGA's UsersetTree. */
export type ExpandTree =
  | { readonly kind: 'union'; readonly children: readonly ExpandTree[] }
  | { readonly kind: 'intersection'; readonly children: readonly ExpandTree[] }
  | { readonly kind: 'exclusion'; readonly base: ExpandTree; readonly subtract: ExpandTree }
  | { readonly kind: 'leaf-users'; readonly users: readonly string[] } // `this` — direct subjects
  | { readonly kind: 'leaf-computed'; readonly userset: string } // computed pointer, "object#relation"
  | { readonly kind: 'leaf-ttu'; readonly tupleset: string; readonly computed: string }; // C9+ pointer
