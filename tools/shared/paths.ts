// Fixed locations for builds and checks. Scratch, the dependency root and the optional inputs come from the environment.
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const slash = (p: string) => p.replaceAll("\\", "/");

/** LUWU_HL_REPO lets a bundled copy of a tool, run from elsewhere, find the repository. */
export const REPO = slash(process.env.LUWU_HL_REPO ?? resolve(import.meta.dirname, "../.."));
export const PACKAGES = `${REPO}/packages`;
/** The dependency root (node_modules): LUWU_HL_NODE_MODULES when the dependencies are installed elsewhere (hoisted by a host repository). */
export const NODE_MODULES = slash(process.env.LUWU_HL_NODE_MODULES ?? `${REPO}/node_modules`);
export const DEMO = `${REPO}/apps/demo`;

/** The earlier provider and its sealed plan (an earlier Luau grammar), a comparison reference for a target that reproduces that plan. */
export const LANDED = `${PACKAGES}/provider/reference/landed`;
export const SEALED_PLAN = `${LANDED}/generated/luwu-ascii-v1.sealed-plan.json`;
export const LUAU_CORPUS = `${REPO}/tools/corpus/luau`;
export const LUWU_CORPUS = `${REPO}/tools/corpus/luwu`;
export const LUAURC_CORPUS = `${REPO}/tools/corpus/luaurc`;
/** Recorded oracle token hashes, one file per target. */
export const EXPECTED_HASHES = `${REPO}/tools/corpus/expected`;

export const ONIG_WASM = `${NODE_MODULES}/vscode-oniguruma/release/onig.wasm`;
export const ONIG_WASM_SHA256 = "76ebc1f0d87b2e7449a45ff3cd1a1546a9f05f54bdac44ee03e8a2b8348897be";
export const VTM_RELEASE = `${NODE_MODULES}/vscode-textmate/release/main.js`;
export const ONIG_RELEASE = `${NODE_MODULES}/vscode-oniguruma/release/main.js`;
export const ESBUILD = `${NODE_MODULES}/esbuild/lib/main.js`;
export const TERSER = `${NODE_MODULES}/terser/main.js`;
export const ASTRO_CLI = `${NODE_MODULES}/astro/bin/astro.mjs`;

/** Build and check output. Defaults to a folder in the OS temp directory. */
export const SCRATCH = slash(process.env.LUWU_HL_SCRATCH ?? `${tmpdir()}/luwu-highlight`);
/** Shared lock for runs that must not overlap other heavy work. Unset means no lock. */
export const BENCH_LOCK = process.env.LUWU_HL_BENCH_LOCK ? slash(process.env.LUWU_HL_BENCH_LOCK) : null;
/** A clone of vscode-textmate at v9.3.2 with its node_modules, for the vendor rebuild and the upstream suite. */
export const VTM_CLONE = process.env.LUWU_HL_VTM_CLONE ? slash(process.env.LUWU_HL_VTM_CLONE) : null;
