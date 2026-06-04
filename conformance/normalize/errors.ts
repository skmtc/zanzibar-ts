// Error taxonomy (CHECKLIST §0.4 / G2). The closed `ErrorCategory` enum now lives in the neutral
// `@zts/model` package so both `@zts/core` and `@zts/conformance` depend on it without core importing
// conformance (honest-oracle boundary). This module re-exports so existing `@/normalize/errors.ts`
// import sites and the `@zts/conformance/normalize/errors` public export remain stable.

export { ERROR_CATEGORIES, type ErrorCategory } from '@zts/model/errors';
