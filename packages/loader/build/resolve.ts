// The highlighter's own packages resolved from its tree through their exports maps, so a build never needs them
// linked into node_modules: a host that installs the dependencies elsewhere (its own hoisted root) still builds.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const PACKAGES = resolve(import.meta.dirname, "../..").replaceAll("\\", "/");

/** One exports entry: a subpath ("." or "./x") or a pattern with one "*". */
export interface ExportRule {
  readonly name: string;
  readonly key: string;
  readonly target: string;
}

/** Every exports entry of every package, exact keys before patterns, longer patterns first (Node's order). */
export function exportRules(): ExportRule[] {
  const rules: ExportRule[] = [];
  for (const dir of readdirSync(PACKAGES, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    let json: { name?: string; exports?: Record<string, string> };
    try { json = JSON.parse(readFileSync(`${PACKAGES}/${dir.name}/package.json`, "utf8")); } catch { continue; }
    if (json.name === undefined || json.exports === undefined) continue;
    for (const [key, target] of Object.entries(json.exports)) rules.push({ name: json.name, key, target: `${PACKAGES}/${dir.name}/${target.replace(/^\.\//, "")}` });
  }
  const rank = (r: ExportRule) => (r.key.includes("*") ? 1 : 0);
  return rules.sort((a, b) => rank(a) - rank(b) || b.key.length - a.key.length);
}

/** The file for a specifier of one of the packages, or null when it names none. */
export function resolveOwn(specifier: string, rules: readonly ExportRule[] = exportRules()): string | null {
  for (const r of rules) {
    if (!specifier.startsWith(r.name)) continue;
    const sub = `.${specifier.slice(r.name.length)}`;
    const star = r.key.indexOf("*");
    if (star < 0) { if (sub === r.key) return r.target; continue; }
    const head = r.key.slice(0, star), tail = r.key.slice(star + 1);
    if (sub.length >= head.length + tail.length && sub.startsWith(head) && sub.endsWith(tail)) return r.target.replace("*", sub.slice(head.length, sub.length - tail.length));
  }
  return null;
}

/** esbuild plugin: the packages' specifiers to their files in this tree. */
export function ownPackagesPlugin() {
  const rules = exportRules();
  return {
    name: "luwu-hl-own-packages",
    setup(b: any) {
      b.onResolve({ filter: /^@luwu\/highlight-/ }, (a: any) => {
        const path = resolveOwn(a.path, rules);
        return path === null ? undefined : { path };
      });
    },
  };
}

/** The same as Vite aliases (regex source and replacement), for a page bundle built by Vite. */
export function ownPackagesAliases(): { find: string; replacement: string }[] {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return exportRules().map(r => {
    const star = r.key.indexOf("*");
    const prefix = escape(r.name);
    if (star < 0) return { find: `^${prefix}${escape(r.key.slice(1))}$`, replacement: r.target };
    return { find: `^${prefix}${escape(r.key.slice(1, star))}(.+)${escape(r.key.slice(star + 1))}$`, replacement: r.target.replace("*", "$1") };
  });
}
