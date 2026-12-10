// Unit checks of hostDocumentEngines with fake engines: one engine per target, made once on the first open that
// names it; requests queued while it is made; each request goes to its document's engine; states tagged with the
// target; unknown documents and refused targets answered with an error, the refusal always ENG_NO_TARGET with the
// factory's message; a refused document's later requests dropped until it is re-opened or closed; a target that
// failed to start made again by the next open, with opens while that start is in flight joining it, and never back in
// the background order whatever its documents ask; background work first for the engine whose document was looked at
// last.
//   bun test/hosts.ts
import { hostDocumentEngines, type SliceableEngine } from "../src/engineHost.ts";
import type { EngineReply, EngineRequest } from "../src/protocol.ts";
import type { ReplyPost } from "../src/workerHost.ts";

const failures: string[] = [];
const check = (cond: boolean, what: string) => { if (!cond) failures.push(what); };

interface Fake extends SliceableEngine { readonly target: string; readonly seen: EngineRequest[]; slices: number }
const made: Fake[] = [];
const replies: EngineReply[] = [];
const sink: ReplyPost = r => replies.push(r);
const slicesRun: string[] = [];
let release: (() => void) | null = null;
let releaseFlaky: (() => void) | null = null;
const calls = new Map<string, number>();
const tick = () => new Promise<void>(r => setTimeout(r, 0));

const host = hostDocumentEngines((target, post) => {
  calls.set(target, (calls.get(target) ?? 0) + 1);
  if (target === "nope") throw new Error("ENG_NO_TARGET asset G has no grammar source.nope");
  if (target === "broken") throw new Error("ENG_GRAMMAR the grammar would not load");
  // The flaky target's first start fails later, as the worker's lazy file does when its fetch fails.
  if (target === "flaky" && calls.get(target) === 1) return Promise.reject(new Error("HL_LAZY_FETCH 503"));
  if (target === "late") return Promise.reject(new Error("HL_LAZY_FETCH 503"));
  const fake: Fake = {
    target, seen: [], slices: 0,
    handle(req) { this.seen.push(req); if (req.t === "open") post({ t: "states", entries: [] }, []); },
    runSlice() { this.slices++; slicesRun.push(target); return this.slices < 2; },
  };
  made.push(fake);
  // The luau engine is made asynchronously, as the worker loads its grammar on first use.
  if (target === "luau") return new Promise<SliceableEngine>(resolve => { release = () => resolve(fake); });
  if (target === "flaky") return new Promise<SliceableEngine>(resolve => { releaseFlaky = () => resolve(fake); });
  return fake;
}, sink);

host.handle({ t: "open", docId: 1, version: 0, text: "a", target: "luwu", vpFrom: 0, vpTo: 1 });
host.handle({ t: "open", docId: 2, version: 0, text: "b", target: "luau", vpFrom: 0, vpTo: 1 });
host.handle({ t: "edit", docId: 2, version: 1, changes: [{ from: 0, oldTo: 1, lines: ["bb"] }] });
host.handle({ t: "open", docId: 3, version: 0, text: "c", target: "luwu", vpFrom: 0, vpTo: 1 });
check(made.length === 2 && made[0]!.target === "luwu" && made[1]!.target === "luau", `one engine per target: ${made.map(m => m.target)}`);
const luwu = made[0]!, luau = made[1]!;
check(luwu.seen.map(r => r.t).join() === "open,open", `the luwu engine saw ${luwu.seen.map(r => r.t)}`);
check(luau.seen.length === 0, "the luau engine handled requests before it was made");
release!();
await Promise.resolve(); await Promise.resolve();
check(luau.seen.map(r => r.t).join() === "open,edit", `queued requests reach the luau engine in order: ${luau.seen.map(r => r.t)}`);
const states = replies.filter(r => r.t === "states") as (EngineReply & { target?: string })[];
check(states.length === 3 && states.filter(r => r.target === "luau").length === 1 && states.filter(r => r.target === "luwu").length === 2, `states tagged with their target: ${JSON.stringify(states.map(r => r.target))}`);

host.handle({ t: "viewport", docId: 3, version: 0, vpFrom: 0, vpTo: 1 });
check(luwu.seen.at(-1)?.t === "viewport" && luau.seen.at(-1)?.t === "edit", "a viewport request went to another document's engine");
check(host.targets().join() === "luwu,luau", `looked-at engine first: ${host.targets()}`);
host.handle({ t: "pull", docId: 2, version: 1, fromLine: 0, toLine: 1 });
check(host.targets().join() === "luau,luwu", `a pull moves its engine first: ${host.targets()}`);
host.handle({ t: "viewport", docId: 1, version: 0, vpFrom: 0, vpTo: 0 });
check(host.targets().join() === "luau,luwu", `an empty viewport moves nothing: ${host.targets()}`);
check(host.hasWork(), "work after requests");
host.step(performance.now() + 1000, () => false);
check(slicesRun[0] === "luau", `background slices start with the looked-at engine: ${slicesRun}`);

const errorsBefore = replies.filter(r => r.t === "error").length;
host.handle({ t: "edit", docId: 99, version: 1, changes: [] });
host.handle({ t: "close", docId: 98 });
const errs = replies.filter(r => r.t === "error").slice(errorsBefore) as (EngineReply & { code: string; docId: number | null })[];
check(errs.length === 1 && errs[0]!.code === "ENG_NO_DOC" && errs[0]!.docId === 99, `an unknown document is an error, an unknown close is not: ${JSON.stringify(errs)}`);
host.handle({ t: "open", docId: 7, version: 0, text: "x", target: "nope" });
const refused = replies.filter(r => r.t === "error").at(-1) as (EngineReply & { code: string; docId: number | null }) | undefined;
check(refused?.code === "ENG_NO_TARGET" && refused.docId === 7, `a refused target answers the open with ENG_NO_TARGET: ${JSON.stringify(refused)}`);
type ErrorReply = EngineReply & { code: string; docId: number | null; message: string };
const errorCount = () => replies.filter(r => r.t === "error").length;
const lastError = () => replies.filter(r => r.t === "error").at(-1) as ErrorReply;
const afterRefusal = errorCount();
host.handle({ t: "edit", docId: 7, version: 1, changes: [] });
host.handle({ t: "viewport", docId: 7, version: 1, vpFrom: 0, vpTo: 1 });
host.handle({ t: "close", docId: 7 });
check(errorCount() === afterRefusal, `a refused document's later requests were answered, though its open's answer already reported the refusal: ${JSON.stringify(replies.slice(-2))}`);
host.handle({ t: "edit", docId: 7, version: 2, changes: [] });
check(lastError().code === "ENG_NO_DOC" && lastError().docId === 7, "a refused document, once closed, is not unknown");
host.handle({ t: "close", docId: 1 });
host.handle({ t: "viewport", docId: 1, version: 0, vpFrom: 0, vpTo: 1 });
check((replies.filter(r => r.t === "error").at(-1) as { docId?: number }).docId === 1, "a closed document is unknown");

// A factory's own ENG_ code stays in the message: the open is answered with ENG_NO_TARGET.
host.handle({ t: "open", docId: 20, version: 0, text: "x", target: "broken" });
check(lastError().code === "ENG_NO_TARGET" && lastError().docId === 20 && lastError().message.startsWith("ENG_GRAMMAR"), `a factory's ENG_ code: ${JSON.stringify(lastError())}`);

// A target that failed to start keeps nothing of it: the next open makes it again, and opens while that start is in
// flight, a refused document's re-open among them, join it.
host.handle({ t: "open", docId: 30, version: 0, text: "f", target: "flaky", vpFrom: 0, vpTo: 1 });
host.handle({ t: "edit", docId: 30, version: 1, changes: [{ from: 0, oldTo: 1, lines: ["ff"] }] });
await tick();
check(lastError().code === "ENG_NO_TARGET" && lastError().docId === 30 && lastError().message === "HL_LAZY_FETCH 503", `a target that failed to start: ${JSON.stringify(lastError())}`);
check(!host.targets().includes("flaky"), `a target that failed to start is still listed: ${host.targets()}`);
const beforeRetry = errorCount();
host.handle({ t: "open", docId: 30, version: 1, text: "ff", target: "flaky", vpFrom: 0, vpTo: 1 });
host.handle({ t: "open", docId: 31, version: 0, text: "g", target: "flaky", vpFrom: 0, vpTo: 1 });
host.handle({ t: "open", docId: 32, version: 0, text: "h", target: "flaky", vpFrom: 0, vpTo: 1 });
check(calls.get("flaky") === 2, `three opens after a failed start started it ${(calls.get("flaky") ?? 0) - 1} times`);
releaseFlaky?.();
await tick();
const flaky = made.find(m => m.target === "flaky");
check(flaky?.seen.filter(r => r.t === "open").map(r => (r as { docId: number }).docId).join() === "30,31,32", `the remade engine opened ${flaky?.seen.map(r => r.t)}`);
host.handle({ t: "edit", docId: 30, version: 2, changes: [] });
check(flaky?.seen.at(-1)?.t === "edit" && errorCount() === beforeRetry, "a re-opened document's edit missed the remade engine");
check(host.targets().includes("flaky"), `the remade target is not listed: ${host.targets()}`);
host.handle({ t: "open", docId: 33, version: 0, text: "x", target: "nope" });
check(calls.get("nope") === 2 && lastError().docId === 33 && lastError().code === "ENG_NO_TARGET", `a refused target's next open: ${calls.get("nope")} starts, ${JSON.stringify(lastError())}`);

// A target whose engine failed never returns to the background order: a thousand refused opens of a factory that
// throws, each followed by its document's viewport, and a document looked at after its target's start failed later.
const listed = host.targets().length;
for (let i = 0; i < 1000; i++) {
  host.handle({ t: "open", docId: 40, version: i, text: "x", target: "nope", vpFrom: 0, vpTo: 1 });
  host.handle({ t: "viewport", docId: 40, version: i, vpFrom: 0, vpTo: 1 });
}
check(host.targets().length === listed && !host.targets().includes("nope"), `a thousand refused opens left the order ${host.targets().length - listed} longer`);
host.handle({ t: "open", docId: 41, version: 0, text: "x", target: "late", vpFrom: 0, vpTo: 1 });
await tick();
host.handle({ t: "viewport", docId: 41, version: 0, vpFrom: 0, vpTo: 1 });
host.handle({ t: "pull", docId: 41, version: 0, fromLine: 0, toLine: 1 });
check(!host.targets().includes("late"), `a target whose start failed is back in the order: ${host.targets()}`);

if (failures.length > 0) { for (const f of failures) console.log(`FAIL ${f}`); console.log(`HOST UNITS FAILED (${failures.length})`); process.exit(1); }
console.log("HOST UNITS OK");
