// Loopback server over site/dist that applies the generated `_headers` with the
// Pages merge rules (src/headers.ts), and Pages' default revalidation for paths
// no rule caches. Check-only extras: /__docs/<name> documents, per-path request
// counts and an optional per-path delay.
//   bun tools/serve.ts [port]
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PAGES_DEFAULT_CACHE, parseHeaders, resolveHeaders } from "../src/headers";
import { DIST } from "./paths";

const TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8", js: "text/javascript", json: "application/json", wasm: "application/wasm", css: "text/css",
};

export interface SiteServer {
  readonly origin: string;
  readonly counts: Map<string, number>;
  /** Hold responses whose path contains `fragment` for `ms` (null clears). */
  delay(fragment: string | null, ms?: number): void;
  close(): Promise<void>;
}

export interface ServeOptions {
  /** Directory to serve (default site/dist); one without _headers gets Pages defaults only. */
  readonly root?: string;
  /** Emulated round trip added to every response (G1/S2 delay model: no bandwidth cap). */
  readonly rtt?: number;
}

export async function startSiteServer(docs: ReadonlyMap<string, string> = new Map(), port = 0, options: ServeOptions = {}): Promise<SiteServer> {
  const root = options.root ?? DIST;
  const rules = existsSync(`${root}/_headers`) ? parseHeaders(readFileSync(`${root}/_headers`, "utf8")) : [];
  const counts = new Map<string, number>();
  let delayed: { fragment: string; ms: number } | null = null;
  const server: Server = createServer((request, response) => {
    let path = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    counts.set(path, (counts.get(path) ?? 0) + 1);
    const send = () => {
      if (path.startsWith("/__docs/")) {
        const text = docs.get(path.slice(8));
        response.writeHead(text === undefined ? 404 : 200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        response.end(text ?? "not found");
        return;
      }
      const file = `${root}${path.endsWith("/") ? `${path}index.html` : path}`;
      if (path.includes("..") || !existsSync(file) || !statSync(file).isFile() || path === "/_headers") {
        response.writeHead(404, { "Content-Type": "text/plain" });
        response.end("not found");
        return;
      }
      const bytes = readFileSync(file);
      const { headers } = resolveHeaders(rules, path);
      headers["cache-control"] ??= PAGES_DEFAULT_CACHE;
      headers["content-type"] = TYPES[file.slice(file.lastIndexOf(".") + 1)] ?? "application/octet-stream";
      headers["content-length"] = String(bytes.byteLength);
      response.writeHead(200, headers);
      response.end(bytes);
    };
    const wait = (options.rtt ?? 0) + (delayed !== null && path.includes(delayed.fragment) ? delayed.ms : 0);
    if (wait > 0) setTimeout(send, wait); else send();
  });
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  const { port: bound } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${bound}`,
    counts,
    delay: (fragment, ms = 0) => { delayed = fragment === null ? null : { fragment, ms }; },
    close: () => new Promise<void>((resolve, reject) => { server.close(e => (e ? reject(e) : resolve())); server.closeAllConnections(); }),
  };
}

if (import.meta.main) {
  const s = await startSiteServer(new Map(), Number(process.argv[2] ?? 4321));
  console.log(`serving ${DIST} at ${s.origin} (Ctrl+C to stop)`);
}
