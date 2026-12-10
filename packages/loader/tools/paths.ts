// Fixed locations for the loader build and checks. apps/demo holds the page's sources only: the build assembles a
// scratch copy of it (WORK) and writes the site to DIST unless given another folder, so the repository is never written.
import { resolve } from "node:path";
import { ASTRO_CLI, DEMO, ESBUILD, NODE_MODULES, ONIG_WASM, SCRATCH as SCRATCH_ROOT, TERSER } from "../../../tools/shared/paths.ts";

export { ASTRO_CLI, ESBUILD, NODE_MODULES, ONIG_WASM, TERSER };
export const LOADER = resolve(import.meta.dirname, "..").replaceAll("\\", "/");
export const SITE = DEMO;
export const SCRATCH = `${SCRATCH_ROOT}/loader`;
export const WORK = `${SCRATCH}/site`;
export const DIST = `${SCRATCH}/dist`;
export const PUBLIC_LEXICAL = `${WORK}/public/_astro/lexical`;
export const GENERATED = `${WORK}/src/generated`;
