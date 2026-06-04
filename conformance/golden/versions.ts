// Pinned reference-engine versions — the coherent set goldens are baked against (Issues P3).
// Bump these together with docker-compose.yml / the npm imports, then re-bake the goldens.
export const ENGINE_VERSIONS: {
  readonly openfga: string;
  readonly syntaxTransformer: string;
  readonly sdk: string;
} = {
  openfga: 'v1.17.0',
  syntaxTransformer: '0.2.1',
  sdk: '0.9.6',
};
