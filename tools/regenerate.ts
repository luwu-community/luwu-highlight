// Rebuilds everything derived from the grammar files, after a grammar (or a corpus file) changed:
//   1. asset G, its manifest and the default pin for every target (packages/provider/tools/buildAssetG.ts);
//   2. the corpus manifests and the recorded oracle token hashes (tools/recordCorpus.ts);
//   3. the worker's TM vendor entry module (packages/loader/build/tmVendor.ts), which follows TM's sources.
//   bun tools/regenerate.ts
// Then read the diff and run `bun tools/check.ts`. A key the provider cannot run exactly is listed as FALLBACK:
// the asset still builds, and the page then starts on Oniguruma instead of the JavaScript provider.
import { spawnSync } from "node:child_process";
import { PACKAGES, REPO } from "./shared/paths.ts";

const steps: [string, string, string[]][] = [
  ["asset G", `${PACKAGES}/provider`, ["tools/buildAssetG.ts"]],
  ["corpus manifest and oracle hashes", REPO, ["tools/recordCorpus.ts"]],
  ["TM vendor entry module", `${PACKAGES}/loader`, ["build/tmVendor.ts"]],
];
for (const [name, cwd, args] of steps) {
  console.log(`== ${name}`);
  const r = spawnSync(process.execPath, args, { cwd, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`regenerate: ${name} failed`);
    process.exit(1);
  }
}
