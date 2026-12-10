// Minified provider bundle sizes: this package (production defines) against the landed package.
//   bun tools/sizes.ts
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
import { LANDED as LANDED_ROOT, SCRATCH } from "../../../tools/shared/paths.ts";

const LANDED = `${LANDED_ROOT}/src/index.ts`;
const OURS = `${import.meta.dir}/../src/index.ts`;
const OUT = `${SCRATCH}/provider/sizes`;
async function size(name: string, entry: string, define: Record<string, string> = {}) {
  const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", minify: true, define, outdir: OUT, naming: `${name}.js` });
  if (!built.success) throw new Error(built.logs.join("\n"));
  const bytes = new Uint8Array(await Bun.file(`${OUT}/${name}.js`).arrayBuffer());
  return { name, raw: bytes.length, gzip9: gzipSync(bytes, { level: 9 }).length, brotli11: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length };
}
const defaults = { __LUWU_HL_PROVIDER_EIGHT_BIT_COPY__: "true", __LUWU_HL_PROVIDER_TEXT_DECODER_COPY__: "false", __LUWU_HL_PROVIDER_REAPPEND_NEWLINE__: "true", __LUWU_HL_PROVIDER_SKIP_CAPTURE_RERUN__: "true", __LUWU_HL_PROVIDER_DISPATCH__: "true", __LUWU_HL_PROVIDER_LITERAL_STARTS_WITH__: "true", __LUWU_HL_PROVIDER_UNFROZEN_CAPTURES__: "true", __LUWU_HL_PROVIDER_LAZY_COMPLEX_TABLE__: "true", __LUWU_HL_PROVIDER_LIGHT_CHECKS__: "true" };
console.log(JSON.stringify({
  bundler: `bun ${Bun.version} build --minify --target browser`,
  rows: [
    await size("landed", LANDED),
    await size("ours-defaults-defined", OURS, defaults),
    await size("ours-undefined", OURS),
    await size("ours-full-checks", OURS, { ...defaults, __LUWU_HL_PROVIDER_LIGHT_CHECKS__: "false" }),
  ],
}));
