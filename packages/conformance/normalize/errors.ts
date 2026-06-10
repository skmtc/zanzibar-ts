// Error taxonomy (CHECKLIST §0.4 / G2). The closed `ErrorCategory` enum now lives in the neutral
// `@zanzibar-ts/model` package so both `@zanzibar-ts/core` and `@zanzibar-ts/conformance` depend on it without core importing
// conformance (honest-oracle boundary). This module re-exports so existing `@/normalize/errors.ts`
// import sites and the `@zanzibar-ts/conformance/normalize/errors` public export remain stable.

export { ERROR_CATEGORIES, type ErrorCategory } from '@zanzibar-ts/model/errors';
