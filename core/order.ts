// Deterministic total order + id-set canonicalization for the engine. Engine-owned (the oracle has
// its own copy in `conformance/normalize/order.ts` — honest-oracle separation). Code-unit comparison,
// not locale-dependent, so results are reproducible everywhere.

export const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Dedupe + sort by the total order — the canonical form of an id/subject set. */
export const sortUnique = (values: readonly string[]): readonly string[] =>
  [...new Set(values)].sort(compareStrings);
