// Deterministic total order + id-set canonicalization (docs/05-normalization.md).
// Uses code-unit string comparison (not locale-dependent) so results are reproducible everywhere.

export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Dedupe + sort by the total order — the canonical form of an id/subject set. */
export function sortUnique(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareStrings);
}

export function idSetsEqual(a: readonly string[], b: readonly string[]): boolean {
  const sa = sortUnique(a);
  const sb = sortUnique(b);
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}
