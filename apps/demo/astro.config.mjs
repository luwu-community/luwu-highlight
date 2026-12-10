// Assembled loader demo, copied from the Task 10 fixture host (s4-astro-host) and cut down. packages/loader/tools/build.ts
// builds it from a scratch copy: the worker files under public/_astro/lexical/, and src/generated/vite.json with the
// page's defines, its module aliases (regex sources) and the folders Astro and Vite write to, all outside the repository.
import { readFileSync } from "node:fs";
import { defineConfig } from "astro/config";

const generated = JSON.parse(readFileSync(new URL("./src/generated/vite.json", import.meta.url), "utf8"));

export default defineConfig({
  outDir: generated.outDir,
  cacheDir: generated.cacheDir,
  vite: {
    cacheDir: generated.viteCacheDir,
    // No source maps; no inlined launcher, which would break script-src.
    build: { sourcemap: false, assetsInlineLimit: 0 },
    define: generated.define,
    resolve: { alias: generated.alias.map((a) => ({ find: new RegExp(a.find), replacement: a.replacement })) },
  },
});
