// Lazy Oniguruma leaf, reached only when the selector falls back (capability, import or engine-init failure on the
// JavaScript leaf). The product provider factory, read-only: the selector verifies and compiles the pinned Wasm and
// runs the canary; the Wasm is never fetched here.
export { createOnigurumaProviderFactory } from "../product/oniguruma/runtime";
