// Static server for demo/dist. /coi/... adds COOP + COEP (cross-origin isolated,
// so the sync call turns on); /plain/... serves the same files without them.
//   bun demo/serve.ts [port]
import { existsSync } from "node:fs";
import { DIST } from "./build.ts";

const ISOLATION = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin" };
const TYPES: Record<string, string> = { ".js": "text/javascript", ".json": "application/json", ".html": "text/html; charset=utf-8" };

export function serveDemo(port = 0) {
  return Bun.serve({
    hostname: "127.0.0.1", port,
    fetch(req) {
      const url = new URL(req.url);
      const m = /^\/(coi|plain)(\/.*)$/.exec(url.pathname);
      if (!m) return Response.redirect("/coi/", 302);
      const rel = m[2] === "/" ? "/index.html" : m[2]!;
      const path = `${DIST}${rel}`;
      if (rel.includes("..") || !existsSync(path)) return new Response("not found", { status: 404 });
      const ext = rel.slice(rel.lastIndexOf("."));
      const headers: Record<string, string> = { "Content-Type": TYPES[ext] ?? "application/octet-stream", "Cache-Control": "no-store" };
      if (m[1] === "coi") Object.assign(headers, ISOLATION);
      return new Response(Bun.file(path), { headers });
    },
  });
}

if (import.meta.main) {
  const s = serveDemo(Number(process.argv[2] ?? 8417));
  console.log(`http://127.0.0.1:${s.port}/coi/  (isolated)   http://127.0.0.1:${s.port}/plain/  (not isolated)`);
}
