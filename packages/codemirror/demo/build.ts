// Builds the static demo into demo/dist (Bun 1.4.0): page, worker, data, index.html, for the target
// LUWU_HL_TARGET names (default: the provider's default target).
//   bun demo/build.ts [--define NAME=value ...]
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { pinPlugins } from "../../../tools/shared/pinPlugin.ts";
import { TARGET } from "../../../tools/shared/targets.ts";

const HERE = import.meta.dir.replaceAll("\\", "/");
export const DIST = (process.env.LUWU_HL_EDITOR_DEMO_DIST ?? `${HERE}/dist`).replaceAll("\\", "/");

export async function buildDemo(extraDefines: Record<string, string> = {}): Promise<void> {
  mkdirSync(`${DIST}/data`, { recursive: true });
  // ENG's provisional define is on so the page's provisionalPaint switch can turn it on or off at run time.
  const define = { __LUWU_HL_EDITOR_DEBUG__: "true", __LUWU_HL_ENGINE_PROVISIONAL__: "true", ...extraDefines };
  for (const [name, entry] of [["main", "main.ts"], ["worker", "worker.ts"]] as const) {
    const r = await Bun.build({ entrypoints: [`${HERE}/${entry}`], target: "browser", format: "esm", outdir: DIST, naming: `${name}.js`, minify: false, define, plugins: pinPlugins(TARGET) as never });
    if (!r.success) { for (const l of r.logs) console.error(l); throw new Error(`build ${name} failed`); }
  }
  copyFileSync(TARGET.asset, `${DIST}/data/asset-g.json`);
  writeFileSync(`${DIST}/index.html`, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><title>Luwu highlighter demo</title><style>html,body{margin:0;background:#fff}</style></head><body><div id="editor"></div><script type="module" src="./main.js"></script></body></html>`);
}

if (import.meta.main) {
  const defines: Record<string, string> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--define") { const [k, v] = argv[++i]!.split("="); defines[k!] = v!; }
  await buildDemo(defines);
  console.log(`built ${DIST}`);
}
