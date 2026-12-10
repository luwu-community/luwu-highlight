// Corpus loading for every check: Lua, Luau and Luwu sources in sorted path order, and the corpora with a manifest
// (Luwu, Luau configuration) read through it, so an edited file fails loudly instead of silently changing a recorded hash.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";

export interface CorpusFile { readonly file: string; readonly text: string }

export const CORPUS_EXTENSIONS: readonly string[] = [".lua", ".luau", ".luwu"];
/** The Luau configuration files and the JSON settings files beside them. */
export const CONFIG_EXTENSIONS: readonly string[] = [".luaurc", ".robloxrc", ".json"];
/** A file with a line longer than this belongs to a target's long set instead of its full set. */
export const LONG_LINE = 2000;

export const splitLines = (text: string): string[] => text.split(/\r?\n/);
export const maxLine = (text: string): number => splitLines(text).reduce((m, l) => Math.max(m, l.length), 0);

export function walk(dir: string, extensions: readonly string[] = CORPUS_EXTENSIONS, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const path = `${dir}/${name}`;
    if (statSync(path).isDirectory()) walk(path, extensions, out);
    else if (extensions.some((e) => name.endsWith(e))) out.push(path);
  }
  return out;
}

/** Every source file under `dir`, with `file` relative to `root`. */
export function loadTree(root: string, dir = root): CorpusFile[] {
  return walk(dir).map((path) => ({ file: path.slice(root.length + 1), text: readFileSync(path, "utf8") }));
}

export interface CorpusManifest {
  readonly files: readonly { readonly file: string; readonly sha256: string }[];
}

/** The files of the manifest in `root` whose path starts with `prefix`, in manifest order, each checked against its SHA-256. */
export function loadManifestCorpus(root: string, prefix = ""): CorpusFile[] {
  const manifest = JSON.parse(readFileSync(`${root}/manifest.json`, "utf8")) as CorpusManifest;
  return manifest.files.filter((f) => f.file.startsWith(prefix)).map((f) => {
    const bytes = readFileSync(`${root}/${f.file}`);
    if (createHash("sha256").update(bytes).digest("hex") !== f.sha256) throw new Error(`HL_CORPUS_IDENTITY ${f.file}`);
    return { file: f.file, text: bytes.toString("utf8") };
  });
}
