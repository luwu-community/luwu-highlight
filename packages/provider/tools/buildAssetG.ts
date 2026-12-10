// Builds asset G for every target of asset-g.config.json: the grammars and a
// plan indexed by their own scanner sources, in one file whose SHA-256 its pin
// fixes.
//   bun tools/buildAssetG.ts                    write each asset and manifest, and the default target's src/assetGPin.ts
//   bun tools/buildAssetG.ts --check            rebuild in memory; exit 1 unless every output matches byte for byte
//   bun tools/buildAssetG.ts --require-native   also exit 1 when any key routes to the Oniguruma fallback
//   bun tools/buildAssetG.ts --target=<name>    one target only
//   bun tools/buildAssetG.ts --config=<file>    another config file
// A grammar update needs only the new file and a rerun. Keys the provider
// cannot run exactly are written as fallback entries and listed on stderr.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

import { buildAssetG } from "./assetG/build.ts";
import { BuildError, loadConfigFile, loadInputs } from "./assetG/inputs.ts";
import { renderPin } from "./assetG/pin.ts";

const ROOT = resolve(import.meta.dirname, "..").replaceAll("\\", "/");
const argument = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const check = process.argv.includes("--check");
const requireNative = process.argv.includes("--require-native");

try {
  const configPath = argument("config") ?? `${ROOT}/asset-g.config.json`;
  const { path, file, resolvePath } = loadConfigFile(configPath);
  const only = argument("target");
  if (only !== undefined && !(only in file.targets)) throw new BuildError(`no target ${only}`);
  const stale: string[] = [];
  let fallbacks = 0;
  for (const target of Object.keys(file.targets)) {
    if (only !== undefined && only !== target) continue;
    const inputs = loadInputs(configPath, target);
    for (const grammar of inputs.grammars) {
      if (grammar.normalizedCrlf) console.error(`buildAssetG: ${grammar.input.path} has CRLF line ends; hashed as LF`);
    }
    const result = await buildAssetG(inputs);
    for (const { key, reason } of result.fallback) console.error(`buildAssetG: ${target}: FALLBACK ${JSON.stringify(key)}: ${reason}`);
    fallbacks += result.fallback.length;

    const outputs: [string, string | Uint8Array][] = [
      [resolvePath(inputs.config.out.asset), result.asset],
      [resolvePath(inputs.config.out.manifest), result.manifest],
    ];
    if (target === file.default) outputs.push([resolvePath(file.pin), renderPin(result.pin, `${path.split("/").pop()} (target ${target})`)]);
    for (const [output, body] of outputs) {
      if (!check) writeFileSync(output, body);
      else if (!existsSync(output) || Buffer.compare(readFileSync(output), Buffer.from(body)) !== 0) stale.push(output);
    }
    console.log(JSON.stringify({
      mode: check ? "check" : "write",
      ...result.summary,
      gzip9: gzipSync(result.asset, { level: 9 }).byteLength,
      brotli11: brotliCompressSync(result.asset, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).byteLength,
    }));
  }
  if (stale.length > 0) throw new BuildError(`stale: ${stale.join(", ")}`);
  if (requireNative && fallbacks > 0) throw new BuildError(`${fallbacks} key(s) route to the Oniguruma fallback`);
} catch (error) {
  if (!(error instanceof BuildError)) throw error;
  console.error(`buildAssetG: ${error.message}`);
  process.exit(1);
}
