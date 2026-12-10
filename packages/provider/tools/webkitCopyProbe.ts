// UNSCORED probe: does WebKit's TextDecoder give 8-bit strings, and what does each exact copy cost?
//   bun tools/webkitCopyProbe.ts
// WebKit has no width test, so width is inferred from YARR scan speed: a copy
// scanned as fast as the JSON copy (8-bit per B1 and RB2) and faster than the
// 16-bit original is 8-bit. Holds the optional lock (LUWU_HL_BENCH_LOCK).
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";

import { loadPlaywright } from "../../../tools/shared/playwright.ts";
import { acquireLock } from "../../../tools/shared/lock.ts";
import { ensureTrace } from "./bench/trace.ts";

const lines: string[] = (await ensureTrace("conformance")).lines;

const PAGE = `<!doctype html><meta charset="utf-8"><script type="module">
window.addEventListener("error", (e) => { window.__result = { error: String(e.message) }; });
try {
const lines = await fetch("/lines").then((r) => r.json());
const host = "\\u0100" + lines.join("");
let at = 1;
const wide = lines.map((l) => { const s = host.slice(at, at + l.length); at += l.length; return s; });
const enc = new TextEncoder(), dec = new TextDecoder();
const A = (s) => JSON.parse(JSON.stringify(s));
const C = (s) => { const c = dec.decode(enc.encode(s)); return c === s ? c : s; };
const B = (s) => s.charCodeAt(s.length - 1) === 10 ? JSON.parse(JSON.stringify(s.slice(0, -1))) + "\\n" : A(s);
const RX = /\\b[a-zA-Z_][a-zA-Z0-9_]*\\b|[(){}\\[\\],.:;=+\\-*\\/]|"[^"]*"/g;
function scan(arr) { let n = 0; const t = performance.now(); for (let r = 0; r < 6; r++) for (const s of arr) { RX.lastIndex = 0; while (RX.exec(s) !== null) n++; } return [(performance.now() - t) * 1e6 / (6 * arr.length), n]; }
function copyCost(f) { const t = performance.now(); let k = 0; for (let r = 0; r < 4; r++) for (const s of wide) k += f(s).length; return (performance.now() - t) * 1e6 / (4 * wide.length); }
const rounds = [];
for (let round = 0; round < 7; round++) {
  const a = wide.map(A), c = wide.map(C), b = wide.map(B);
  const order = round % 2 === 0 ? ["wide", "json", "decoder", "reappend"] : ["reappend", "decoder", "json", "wide"];
  const t = {};
  for (const name of order) t[name] = scan(name === "wide" ? wide : name === "json" ? a : name === "reappend" ? b : c)[0];
  rounds.push({ scanNsPerLine: t, copyNsPerLine: { json: copyCost(A), decoder: copyCost(C), reappend: copyCost(B) }, equal: c.every((x, i) => x === wide[i]) && a.every((x, i) => x === wide[i]) && b.every((x, i) => x === wide[i]) });
}
window.__result = { rounds, ua: navigator.userAgent, isolated: self.crossOriginIsolated };
} catch (e) { window.__result = { error: String((e && e.stack) || e) }; }
</script>`;

const held = await acquireLock("provider webkit copy probe (unscored)", 40 * 60_000);
const startedAt = new Date().toISOString();
let result: any = null;
try {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/lines") return Response.json(lines);
    return new Response(PAGE, { headers: { "content-type": "text/html", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" } });
  } });
  const browser = await loadPlaywright().launch("webkit");
  try {
    const page = await (await browser.newContext({ viewport: null })).newPage();
    await page.goto(`http://127.0.0.1:${server.port}/`);
    await page.waitForFunction(() => (window as any).__result, null, { timeout: 180_000 });
    result = await page.evaluate(() => (window as any).__result);
    result.version = browser.version();
  } finally {
    await browser.close();
    server.stop(true);
  }
} finally {
  held.release();
}
if (result?.error) { console.log(JSON.stringify({ mode: "webkit-copy-probe", error: result.error })); process.exit(1); }
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
const pick = (f: (r: any) => number) => +med(result.rounds.map(f)).toFixed(0);
console.log(JSON.stringify({
  mode: "webkit-copy-probe (UNSCORED)", lock: { startedAt, releasedAt: new Date().toISOString() }, version: result.version, isolated: result.isolated,
  medianScanNsPerLine: { wide16: pick((r) => r.scanNsPerLine.wide), jsonCopy: pick((r) => r.scanNsPerLine.json), decoderCopy: pick((r) => r.scanNsPerLine.decoder), reappendCopy: pick((r) => r.scanNsPerLine.reappend) },
  medianCopyNsPerLine: { json: pick((r) => r.copyNsPerLine.json), decoder: pick((r) => r.copyNsPerLine.decoder), reappend: pick((r) => r.copyNsPerLine.reappend) },
  allEqual: result.rounds.every((r: any) => r.equal), rounds: result.rounds,
}));
