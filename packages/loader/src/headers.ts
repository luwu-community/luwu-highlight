// Cloudflare Pages `_headers` as a pure table, plus the merge-rule checker the
// Task 10 amendment carries forward to Task 11: every rule matching a path
// applies, and a header set by two matching rules is comma-joined, so a CSP must
// never come from more than one rule and no CSP rule may match `/*`.
import type { SiteOptions } from "./features";

export interface HeaderRule { readonly path: string; readonly headers: Readonly<Record<string, string>> }

export const IMMUTABLE = "public, max-age=31536000, immutable";
/** Pages' default for a cacheable asset with no rule (CF-PAGES-SERVE). */
export const PAGES_DEFAULT_CACHE = "public, max-age=0, must-revalidate";
export const WORKER_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";

export function documentCsp(inlineScriptHashes: readonly string[]): string {
  const hashes = inlineScriptHashes.map(h => ` 'sha256-${h}'`).join("");
  // CodeMirror and Astro inject <style> elements, hence style-src 'unsafe-inline'.
  return `default-src 'none'; script-src 'self'${hashes}; worker-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`;
}

/** Where the rules apply: the documents, the page's own assets, and the folder the worker chunk and its assets are served from. */
export interface HeaderPaths {
  readonly documents: readonly string[];
  readonly assets: readonly string[];
  readonly worker: string;
}
/** The assembled demo's layout. */
export const DEMO_PATHS: HeaderPaths = { documents: ["/", "/index.html"], assets: ["/_astro/*"], worker: "/_astro/lexical/*" };

export function headerRules(options: SiteOptions, inlineScriptHashes: readonly string[], paths: HeaderPaths = DEMO_PATHS): HeaderRule[] {
  const isolate = options.crossOriginIsolation;
  const page: Record<string, string> = {
    "Content-Security-Policy": documentCsp(inlineScriptHashes),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  if (isolate) {
    page["Cross-Origin-Opener-Policy"] = "same-origin";
    page["Cross-Origin-Embedder-Policy"] = "require-corp";
  }
  const assets: Record<string, string> = { "Cache-Control": IMMUTABLE, "X-Content-Type-Options": "nosniff" };
  if (isolate) {
    assets["Cross-Origin-Resource-Policy"] = "same-origin";
    assets["Cross-Origin-Embedder-Policy"] = "require-corp";
  }
  // A worker's CSP comes from its own script response, not the page; its folder takes the asset headers from its own rule unless an asset rule already covers it.
  const probe = paths.worker.replace(/\*$/, "probe.js");
  const covered = paths.assets.some(a => patternRegex(a).test(probe));
  return [
    ...paths.documents.map(path => ({ path, headers: page })),
    ...paths.assets.map(path => ({ path, headers: assets })),
    { path: paths.worker, headers: covered ? { "Content-Security-Policy": WORKER_CSP } : { ...assets, "Content-Security-Policy": WORKER_CSP } },
  ];
}

export function renderHeaders(rules: readonly HeaderRule[]): string {
  return rules.map(r => `${r.path}\n${Object.entries(r.headers).map(([k, v]) => `  ${k}: ${v}`).join("\n")}\n`).join("\n");
}

export function parseHeaders(text: string): HeaderRule[] {
  const rules: { path: string; headers: Record<string, string> }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) { rules.push({ path: line.trim(), headers: {} }); continue; }
    const at = line.indexOf(":");
    if (rules.length === 0 || at < 0) throw new Error(`HEADERS_PARSE: ${line}`);
    rules[rules.length - 1]!.headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return rules;
}

const patternRegex = (path: string): RegExp =>
  new RegExp(`^${path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/:[A-Za-z]\w*/g, "[^/]+")}$`);

/** Headers Pages would send for a path: every matching rule, repeated names comma-joined. */
export function resolveHeaders(rules: readonly HeaderRule[], path: string): { headers: Record<string, string>; sources: Record<string, string[]> } {
  const headers: Record<string, string> = {};
  const sources: Record<string, string[]> = {};
  for (const rule of rules) {
    if (!patternRegex(rule.path).test(path)) continue;
    for (const [name, value] of Object.entries(rule.headers)) {
      const key = name.toLowerCase();
      headers[key] = key in headers ? `${headers[key]}, ${value}` : value;
      (sources[key] ??= []).push(rule.path);
    }
  }
  return { headers, sources };
}

/** Problems with a rule table; empty means it passes. */
export function checkHeaders(rules: readonly HeaderRule[], samplePaths: readonly string[]): string[] {
  const problems: string[] = [];
  if (rules.length > 100) problems.push(`more than 100 rules (${rules.length})`);
  for (const rule of rules) {
    for (const [name, value] of Object.entries(rule.headers)) {
      if (`${name}: ${value}`.length > 2000) problems.push(`${rule.path} ${name}: line over 2,000 characters`);
      if (name.toLowerCase() === "content-security-policy" && patternRegex(rule.path).test("/__any/probe")) problems.push(`CSP rule ${rule.path} matches /*`);
    }
  }
  for (const path of samplePaths) {
    const { sources } = resolveHeaders(rules, path);
    for (const [name, from] of Object.entries(sources)) if (from.length > 1) problems.push(`${path}: ${name} set by ${from.join(" and ")} (comma-joined)`);
  }
  return problems;
}
