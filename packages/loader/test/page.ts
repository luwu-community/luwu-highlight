// Unit checks of the page function in a simulated DOM (happy-dom) on a fake worker, unbundled as the loader README
// says: the build function's defines set as globals first. Covers views per target, a hidden view (nothing sent
// while hidden, one message when shown), the guess switch reaching every view, settled routed by document, seeds
// from the prerender and from its static block markup, the host's clock for the start-up deadline, the embed's
// paint-cache switch, a second asset: its own worker and identity, and a view moved to it keeping its colours, and the
// lazy targets: on the first asset's worker whatever asset a view names, prefetch and its attempts, their seeds'
// identity and the first worker's, refusals, the split topology's page grammar, colours carried from another target
// dropped on refusal, and a target no asset serves refused by name.
//   bun test/page.ts
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Window } from "happy-dom";
import { buildHighlighter } from "../build/index";

const failures: string[] = [];
const check = (cond: unknown, what: string) => { if (!cond) failures.push(what); };
const tick = (ms = 0) => new Promise<void>(r => setTimeout(r, ms));

// 1. DOM globals, then the build's defines, then the modules that read them.
const win = new Window({ url: "https://hl.test/app/", width: 1024, height: 768 });
const g = globalThis as Record<string, unknown>;
for (const name of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver", "ResizeObserver",
  "IntersectionObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "getSelection", "Range", "KeyboardEvent", "MouseEvent",
  "InputEvent", "FocusEvent", "CompositionEvent", "CustomEvent", "DOMRect", "HTMLStyleElement", "CSSStyleSheet", "ShadowRoot"]) {
  const value = (win as unknown as Record<string, unknown>)[name];
  if (value !== undefined) g[name] = typeof value === "function" && /^[a-z]/.test(name) ? (value as Function).bind(win) : value;
}
const scratch = `${(process.env["LUWU_HL_SCRATCH"] ?? `${tmpdir()}/luwu-highlight`).replaceAll("\\", "/")}/loader/page-test`;
const build = await buildHighlighter({ outDir: `${scratch}/out`, publicPath: "/static/hl/", scratchDir: `${scratch}/build`, clean: true, extraAssets: ["luwu-b1398ae"], lazyAssets: ["luaurc", "json"] });
for (const [name, value] of Object.entries(build.defines)) g[name] = JSON.parse(value);
const { EditorState } = await import("@codemirror/state");
const { EditorView } = await import("@codemirror/view");
const { createHighlighterPage } = await import("../src/page/index");
const { controllerOf } = await import("@luwu/highlight-codemirror/extension");

type Request = { t: string; docId?: number; [k: string]: unknown };
class FakeWorker {
  posted: unknown[] = [];
  onmessage: ((e: unknown) => void) | null = null;
  terminated = false;
  private readonly listeners = new Map<string, Set<(e: unknown) => void>>();
  postMessage(m: unknown): void { this.posted.push(m); }
  addEventListener(type: string, l: (e: unknown) => void): void { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(l); }
  removeEventListener(type: string, l: (e: unknown) => void): void { this.listeners.get(type)?.delete(l); }
  terminate(): void { this.terminated = true; }
  deliver(data: unknown): void { const e = { type: "message", data }; this.onmessage?.(e); for (const l of [...(this.listeners.get("message") ?? [])]) l(e); }
  fail(): void { for (const l of [...(this.listeners.get("error") ?? [])]) l({ type: "error", message: "test", preventDefault() {} }); }
  requests(): Request[] { return this.posted.flatMap(m => ((m as { k?: string }).k === "req" ? [(m as { req: Request }).req] : [])); }
}
/** Answers the start-up supervisor's initialize as a worker that started does, so later messages reach the engine side. */
const startUp = (w: FakeWorker): void => {
  const init = w.posted.find(m => (m as { type?: string }).type === "initialize") as { epoch: number; attempt: number; request: number } | undefined;
  if (init === undefined) throw new Error("the page posted no initialize");
  w.deliver({ type: "ready", epoch: init.epoch, attempt: init.attempt, request: init.request });
};
class FakeClock {
  armed: { at: number; run: () => void; id: number }[] = [];
  now = 0;
  private next = 1;
  setTimeout = (run: () => void, ms: number) => { const id = this.next++; this.armed.push({ at: this.now + ms, run, id }); return id; };
  clearTimeout = (id: unknown) => { this.armed = this.armed.filter(a => a.id !== id); };
  advance(ms: number): void { this.now += ms; for (const a of this.armed.filter(a => a.at <= this.now)) { this.armed = this.armed.filter(b => b !== a); a.run(); } }
}
const wallClock = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (h: unknown) => clearTimeout(h as number) };
const mount = (text: string, extension: unknown) => {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return new EditorView({ parent, state: EditorState.create({ doc: text, extensions: [extension as never] }) });
};
/** Splices replayed on lines, as the engine applies them. */
const applySplices = (lines: string[], changes: readonly { from: number; oldTo: number; lines: readonly string[] }[]) => {
  const out = [...lines];
  for (const c of changes) out.splice(c.from, c.oldTo - c.from, ...c.lines);
  return out;
};

// 2. Views per target; the luau target appears only with the first luau view.
{
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  const a = mount("local a = 1\n", page.extension("luwu"));
  await tick();
  check(!worker.requests().some(r => r.target === "luau"), "the luau target was named before a luau view existed");
  const b = mount(Array.from({ length: 30 }, (_, i) => `local b${i}: number = ${i}`).join("\n"), page.extension("luau"));
  const c = mount("local c = 3\n", page.extension());
  await tick();
  const opens = worker.requests().filter(r => r.t === "open");
  check(opens.length === 3 && new Set(opens.map(o => o.docId)).size === 3, `three views open three documents: ${JSON.stringify(opens.map(o => o.docId))}`);
  check(opens[0]!.target === "luwu" && opens[1]!.target === "luau", `targets on open: ${opens.map(o => o.target)}`);
  check(opens[2]!.target === build.defines["__LUWU_HL_LOADER_TARGET__"]!.replace(/"/g, ""), `a view naming no target gets the build's default target: ${opens[2]!.target}`);
  check(page.extension("luau") === page.extension("luau"), "the extension of a target is one object");

  // 3. The guess switch reaches every view.
  let mark = worker.requests().length;
  page.setGuess(false);
  const guesses = worker.requests().slice(mark).filter(r => r.t === "guess" && r.on === false);
  check(guesses.length === 3, `guess off reached ${guesses.length} of 3 views`);

  // 4. A hidden view sends nothing; shown, one message with the composed change, its viewport and the guess switch.
  const textBefore = b.state.doc.toString().split("\n");
  page.setVisible(b, false);
  mark = worker.requests().length;
  b.dispatch({ changes: { from: 0, insert: "-- first\n" } });
  b.dispatch({ changes: { from: b.state.doc.length, insert: "\nreturn b" } });
  b.dispatch({ changes: { from: 3, to: 8, insert: "renamed" } });
  page.setGuess(true);
  await tick(5);
  const whileHidden = worker.requests().slice(mark).filter(r => r.docId === opens[1]!.docId);
  check(whileHidden.length === 0, `a hidden view sent ${whileHidden.map(r => r.t)}`);
  mark = worker.requests().length;
  page.setVisible(b, true);
  const onShow = worker.requests().slice(mark).filter(r => r.docId === opens[1]!.docId);
  check(onShow.length === 1 && onShow[0]!.t === "edit", `shown, the view sent ${onShow.map(r => r.t)}`);
  const edit = onShow[0] as Request & { changes: { from: number; oldTo: number; lines: string[] }[]; vpFrom: number; vpTo: number; guess?: boolean };
  check(edit?.changes && applySplices(textBefore, edit.changes).join("\n") === b.state.doc.toString(), "the composed change does not turn the old text into the new one");
  check(edit && edit.guess === true && typeof edit.vpFrom === "number" && edit.vpTo > edit.vpFrom, `the one message carries the viewport and the guess switch: ${JSON.stringify({ vpFrom: edit?.vpFrom, vpTo: edit?.vpTo, guess: edit?.guess })}`);

  // 5. Edits that outgrow the document reopen it whole; shown with no change, a viewport request.
  page.setVisible(c, false);
  for (let i = 0; i < 4; i++) c.dispatch({ changes: { from: 0, to: c.state.doc.length, insert: `local c${i} = ${i}\n` } });
  mark = worker.requests().length;
  page.setVisible(c, true);
  const reopen = worker.requests().slice(mark);
  check(reopen.length === 1 && reopen[0]!.t === "open" && reopen[0]!.text === c.state.doc.toString(), `outgrown edits reopen the document: ${reopen.map(r => r.t)}`);
  page.setVisible(a, false);
  mark = worker.requests().length;
  page.setVisible(a, true);
  const vp = worker.requests().slice(mark);
  check(vp.length === 1 && vp[0]!.t === "viewport", `shown with nothing pending, the view asks for its viewport: ${vp.map(r => r.t)}`);

  // 6. A view hidden when made opens only when shown; destroyed hidden and never opened, it sends nothing.
  const d = mount("local d = 4\n", page.extension("luwu"));
  page.setVisible(d, false);
  mark = worker.requests().length;
  await tick();
  d.dispatch({ changes: { from: 0, insert: "-- d\n" } });
  check(worker.requests().length === mark, "a view hidden in the task that made it sent something");
  page.setVisible(d, true);
  const late = worker.requests().slice(mark);
  check(late.length === 1 && late[0]!.t === "open" && late[0]!.text === d.state.doc.toString(), `shown, it opens with its current text: ${late.map(r => r.t)}`);
  const e = mount("local e = 5\n", page.extension("luwu"));
  page.setVisible(e, false);
  mark = worker.requests().length;
  e.destroy();
  await tick();
  check(worker.requests().length === mark, "a never-opened view sent something when destroyed");

  // 7. Settled is routed by document.
  const settledA: number[] = [], settledB: number[] = [];
  page.onSettled(a, v => settledA.push(v));
  page.onSettled(b, v => settledB.push(v));
  worker.deliver({ t: "settled", docId: opens[1]!.docId, version: 3, lineTotal: 3 });
  check(settledA.length === 0 && settledB.join() === "3", `settled for b reached a: ${settledA}, b: ${settledB}`);

  a.destroy(); b.destroy(); c.destroy(); d.destroy();
  const closes = worker.requests().filter(r => r.t === "close");
  check(closes.length === 4, `destroyed views close their documents: ${closes.length}`);
}

// 8. Seeds: the prerender's seed, its static block, its inner markup; another text or identity is refused.
{
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  const text = "local s = \"text\" -- note\nreturn s";
  const pre = build.prerender(text, { target: "luwu" });
  for (const [name, prerender] of [["seed", pre.seed], ["block", pre.block], ["inner", pre.html]] as const) {
    const view = mount(text, page.extension("luwu"));
    const outcome = await page.seed(view, { prerender });
    await tick();
    const marks = view.contentDOM.querySelectorAll("[class*=lw-r]").length;
    check(outcome.kind === "prerender" && outcome.lines === 2 && marks > 0, `seed from the ${name}: ${JSON.stringify(outcome)}, ${marks} marks`);
    view.destroy();
  }
  const other = mount("local other = 1", page.extension("luwu"));
  check((await page.seed(other, { prerender: pre.block })).kind === "none", "a prerender of another text was taken");
  other.destroy();
  const foreign = pre.block.replace(/data-lw-identity="[^"]*"/, "data-lw-identity=\"another\"");
  const third = mount(text, page.extension("luwu"));
  check((await page.seed(third, { prerender: foreign })).kind === "none", "a block of another build was taken");
  check((await page.seed(third, { prerender: pre.block.replace("data-lw-target=\"luwu\"", "data-lw-target=\"luau\"") })).kind === "none", "a block of another target was taken");
  third.destroy();
}

// 8b. Contract facts: role colours are plain class rules, and a page mark at Prec.highest nests inside the role marks.
{
  const { Prec, StateField } = await import("@codemirror/state");
  const { Decoration } = await import("@codemirror/view");
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  const text = "local s = \"text\" -- note";
  const pageMark = Decoration.mark({ class: "page-semantic" });
  const field = StateField.define({ create: () => Decoration.set([pageMark.range(6, 24)]), update: d => d, provide: f => EditorView.decorations.from(f) });
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc: text, extensions: [page.extension("luwu"), Prec.highest(field)] }) });
  await page.seed(view, { prerender: build.prerender(text, { target: "luwu" }).seed });
  await tick();
  const pageSpans = [...view.contentDOM.querySelectorAll(".page-semantic")];
  const insideRoles = pageSpans.filter(el => el.parentElement?.className.startsWith("lw-r")).length;
  const wrapsRole = pageSpans.some(el => el.querySelector("[class*=lw-r]") !== null);
  check(insideRoles >= 4 && !wrapsRole, `a page mark at Prec.highest is not the inner element: ${view.contentDOM.innerHTML}`);
  const css = [...document.querySelectorAll("style")].map(el => el.textContent ?? "").join("\n");
  const rules = css.match(/[^{}]*\.lw-r\d+[^{}]*\{/g) ?? [];
  check(rules.length >= 10 && rules.every(r => !/[>+~]/.test(r)), `role colours are not plain class rules: ${rules.slice(0, 3).join(" | ")}`);
  view.destroy();
}

// 9. The start-up deadline runs on the host's clock; expired, the page fails with S4_TIMEOUT and terminates the worker.
{
  const worker = new FakeWorker();
  const clock = new FakeClock();
  const page = createHighlighterPage({ worker: worker as never, clock, paintCache: false });
  await tick(20);
  check(clock.armed.length === 1, `the page armed ${clock.armed.length} timers on the host's clock`);
  check(page.status.state === "starting" && page.failure === null, `before the deadline: ${JSON.stringify(page.status)}`);
  const statuses: string[] = [];
  page.onStatus(s => statuses.push(`${s.state}:${s.failure}`));
  clock.advance(Number(build.defines["__LUWU_HL_LOADER_S4_DEADLINE_MS__"]));
  await tick();
  check(page.status.state === "failed" && page.failure === "S4_TIMEOUT" && worker.terminated, `after the deadline: ${JSON.stringify(page.status)}, terminated ${worker.terminated}`);
  check(statuses.join() === "failed:S4_TIMEOUT", `status listeners heard ${statuses}`);
  const failing = new FakeWorker();
  const other = createHighlighterPage({ worker: failing as never, clock: new FakeClock(), paintCache: false });
  failing.fail();
  await tick();
  check(other.failure === "S4_WORKER_FAILED", `a worker error fails the page with S4_WORKER_FAILED: ${other.failure}`);
}

// 10. The paint-cache switch: off, nothing opens IndexedDB.
{
  let opens = 0;
  g["indexedDB"] = { open: () => { opens++; throw new Error("test"); } };
  createHighlighterPage({ worker: new FakeWorker() as never, clock: wallClock, paintCache: false });
  check(opens === 0, "paintCache false opened IndexedDB");
  createHighlighterPage({ worker: new FakeWorker() as never, clock: wallClock });
  check(opens === 1, `the paint cache on opens IndexedDB once: ${opens}`);
  delete g["indexedDB"];
}

// 11. A second asset: its worker starts on the first view that names it, from its own URL with its own S4 identity,
// and its views open there; a view moved between assets keeps its colours until the new worker's arrive, and the
// seed gates use that asset's identity.
{
  const { Compartment } = await import("@codemirror/state");
  type Made = FakeWorker & { readonly url: string };
  const made: Made[] = [];
  const realWorker = g["Worker"];
  g["Worker"] = class extends FakeWorker { constructor(readonly url: string) { super(); made.push(this); } };
  const second = build.assetBuilds[1]!;
  const assets = JSON.parse(build.defines["__LUWU_HL_LOADER_ASSETS__"]!) as { name: string; identity: string; s4: { javascript: { assetId: string } } }[];
  const batchOf = (docId: number, lines: readonly (readonly number[])[]) => {
    const prefix = new Uint32Array(lines.length + 1);
    lines.forEach((l, i) => { prefix[i + 1] = prefix[i]! + l.length; });
    return {
      t: "batch", docId, version: 0, kind: "visible", firstLine: 0, lineCount: lines.length, pairs: Uint32Array.from(lines.flat()), prefix,
      startState: 0, endStates: new Uint32Array(lines.length), exact: true, statesOnly: false, layout: "pairs", exactTo: lines.length, lineTotal: lines.length,
    };
  };
  const KEYWORD = (5 << 8) | 6;
  const text = "local a = 1\nlocal b = 2";
  /** A view on the first asset with both lines coloured by its worker, in a compartment the test moves. */
  const coloured = async (page: ReturnType<typeof createHighlighterPage>, worker: FakeWorker) => {
    const slot = new Compartment();
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({ parent, state: EditorState.create({ doc: text, extensions: [slot.of(page.extension("luwu"))] }) });
    await tick();
    const open = worker.requests().filter(r => r.t === "open").at(-1)!;
    worker.deliver(batchOf(open.docId!, [[0, KEYWORD], [0, KEYWORD]]));
    await tick();
    return { view, slot, docId: open.docId! };
  };
  const marks = (view: InstanceType<typeof EditorView>) => [...view.contentDOM.querySelectorAll("[class*=lw-r]")].map(el => `${el.className}:${el.textContent}`).join();

  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  check(page.assets.join() === `${build.asset},${second.name}` && build.assetBuilds.length === 2, `the page's assets: ${page.assets}`);
  check(page.assetWorker(second.name) === null && made.length === 0, "the second asset's worker started before a view named it");
  let threw = "";
  try { page.extension("luwu", "nope"); } catch (e) { threw = String(e); }
  check(threw.includes("HL_NO_ASSET"), `an unknown asset: ${threw}`);
  const ext = page.extension("luwu", second.name);
  check(made.length === 1 && made[0]!.url === second.workerUrl && page.extension("luwu", second.name) === ext && made.length === 1, `one worker for the second asset, from its URL: ${made.map(w => w.url)}`);
  check(second.workerUrl !== build.workerUrl && second.assetUrl !== build.assetUrl, "the second asset shares the first one's worker or asset file");
  const secondWorker = made[0]!;
  check(page.assetWorker(second.name)?.worker === (secondWorker as never), "assetWorker gives the second asset's worker");
  await tick(5);
  const init = secondWorker.posted.find(m => (m as { type?: string }).type === "initialize") as { assets?: { javascript: { assetId: string } } } | undefined;
  check(init?.assets?.javascript.assetId === assets[1]!.s4.javascript.assetId && assets[1]!.s4.javascript.assetId !== assets[0]!.s4.javascript.assetId, `the second worker's S4 identity: ${JSON.stringify(init?.assets)}`);

  const { view, slot, docId } = await coloured(page, worker);
  const before = marks(view);
  check(before === "lw-r6:local,lw-r6:local", `the first worker's colours: ${before}`);
  view.dispatch({ effects: slot.reconfigure(ext) });
  check(marks(view) === before, `moved to the second asset, the view lost its colours: ${marks(view)}`);
  check(controllerOf(view)?.highlighter === page.assetWorker(second.name)?.highlighter, "the moved view is not the second asset's");
  await tick();
  const open = secondWorker.requests().find(r => r.t === "open");
  check(open?.text === text && worker.requests().some(r => r.t === "close" && r.docId === docId), `the view moved its document to the second worker: ${JSON.stringify(open)}`);
  secondWorker.deliver({ t: "ready", identity: assets[1]!.identity });
  check(page.assetWorker(second.name)?.stats.seedsDroppedOnIdentity === 0 && marks(view) === before, `its own identity dropped the carried colours: ${marks(view)}`);
  secondWorker.deliver(batchOf(open!.docId!, [[0, KEYWORD], [6, (1 << 8) | 9]]));
  await tick();
  check(marks(view) === "lw-r6:local,lw-r9:b", `the second worker's spans replace the carried ones: ${marks(view)}`);

  // The guess switch reaches both workers; a prerender of the first asset does not seed a view of the second.
  page.setGuess(false);
  check(worker.requests().some(r => r.t === "guess") === false && secondWorker.requests().some(r => r.t === "guess" && r.on === false), "guess off did not reach the second asset's view");
  const pre = build.prerender(text, { target: "luwu" });
  const other = mount(text, ext);
  check((await page.seed(other, { prerender: pre.seed })).kind === "none" && (await page.seed(other, { prerender: pre.block })).kind === "none", "the first asset's prerender seeded a view of the second");
  other.destroy();
  view.destroy();

  // A worker answering with another asset's identity drops the carried colours.
  const worker2 = new FakeWorker();
  const page2 = createHighlighterPage({ worker: worker2 as never, clock: wallClock, paintCache: false, pageEngine: false });
  const moved = await coloured(page2, worker2);
  moved.view.dispatch({ effects: moved.slot.reconfigure(page2.extension("luwu", second.name)) });
  made.at(-1)!.deliver({ t: "ready", identity: assets[0]!.identity });
  check(page2.assetWorker(second.name)?.stats.seedsDroppedOnIdentity === 2 && marks(moved.view) === "", `the first asset's identity on the second worker kept ${marks(moved.view)}`);
  moved.view.destroy();
  g["Worker"] = realWorker;
}

// 12. Lazy targets: a view of one opens on the first asset's worker whatever asset it names, and starts no other
// worker; prefetch posts one message, naming its attempt, while one is in flight, and settles on the worker's answer to
// that attempt: a failure that answers no attempt of its, as an earlier fetch's does, leaves it waiting; a failed answer
// rejects and the next prefetch posts again under a new attempt; once the file is served, by a prefetch or a view's
// open, prefetch resolves with no message.
{
  type Made = FakeWorker & { readonly url: string };
  const made: Made[] = [];
  const realWorker = g["Worker"];
  g["Worker"] = class extends FakeWorker { constructor(readonly url: string) { super(); made.push(this); } };
  const second = build.assetBuilds[1]!.name;
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  const view = mount("{\"a\": 1}", page.extension("json", second));
  await tick();
  startUp(worker);
  check(made.length === 0, `a lazy target's view started the named asset's worker: ${made.map(w => w.url)}`);
  check(worker.requests().some(r => r.t === "open" && r.target === "json"), "a lazy target's view did not open on the first asset's worker");
  check(page.extension("json", second) === page.extension("json"), "a lazy target's extension differs by the asset named");
  const prefetch = (page as { prefetch?: () => Promise<void> }).prefetch?.bind(page);
  check(typeof prefetch === "function", "the page has no prefetch");
  if (prefetch) {
    type Asked = { t?: string; attempt?: unknown };
    const asked = () => worker.posted.filter(m => (m as Asked).t === "prefetch") as Asked[];
    const prefetches = () => asked().length;
    const outcome = (p: Promise<void>, ms = 2000) => Promise.race([p.then(() => "resolved", (e: unknown) => `rejected ${String((e as Error)?.message ?? e)}`), tick(ms).then(() => "pending")]);
    const first = prefetch(), again = prefetch();
    check(prefetches() === 1 && typeof asked()[0]!.attempt === "number", `two prefetches in flight posted ${JSON.stringify(asked())}`);
    const attempt = asked()[0]!.attempt;
    worker.deliver({ t: "lazy", ok: false, code: "HL_LAZY_FETCH", attempts: [] });
    check((await outcome(first, 50)) === "pending", "a failure that answered no attempt of the prefetch settled it");
    worker.deliver({ t: "lazy", ok: false, code: "HL_LAZY_FETCH", attempts: [attempt] });
    const failed = [await outcome(first), await outcome(again)];
    check(failed[0]!.startsWith("rejected HL_LAZY_FETCH") && failed[1]!.startsWith("rejected"), `a failed prefetch: ${failed}`);
    const retried = outcome(prefetch());
    check(prefetches() === 2 && typeof asked()[1]!.attempt === "number" && asked()[1]!.attempt !== attempt, `the prefetch after a failure: ${JSON.stringify(asked())}`);
    worker.deliver({ t: "lazy", ok: true });
    check((await retried) === "resolved", `a served prefetch: ${await retried}`);
    check((await outcome(prefetch())) === "resolved" && prefetches() === 2, `a prefetch of a served file posted a message: ${prefetches()}`);
    const other = new FakeWorker();
    const page2 = createHighlighterPage({ worker: other as never, clock: wallClock, paintCache: false, pageEngine: false });
    await tick();
    startUp(other);
    other.deliver({ t: "lazy", ok: true });
    check((await outcome((page2 as unknown as { prefetch(): Promise<void> }).prefetch())) === "resolved" && other.posted.every(m => (m as { t?: string }).t !== "prefetch"),
      "a file served by a view's open was prefetched again");
  }
  view.destroy();
  g["Worker"] = realWorker;
}

// 13. A lazy target's seeds, prerenders and paint-cache records carry the lazy file's identity, whatever asset the view
// names; the worker's own targets keep the build's.
{
  const lazyRecord = JSON.parse(build.defines["__LUWU_HL_LOADER_LAZY__"] ?? "null") as { identity: string } | null;
  const { seedIdentity } = await import("../src/page/index");
  const second = build.assetBuilds[1]!.name;
  check(lazyRecord !== null && seedIdentity("json") === `${lazyRecord.identity}#json` && seedIdentity("json.comments", second) === `${lazyRecord.identity}#json.comments`,
    `a lazy target's seed identity: ${seedIdentity("json")}, ${seedIdentity("json.comments", second)}`);
  check(seedIdentity("luwu") === `${build.identity.key}#luwu`, `the first asset's seed identity: ${seedIdentity("luwu")}`);
  {
    const text = "{\"a\": 1}";
    const seedOf = (identity: string) => ({ identity, lineCount: 1, prefix: [0, 2], pairs: [0, 266], text });
    const page = createHighlighterPage({ worker: new FakeWorker() as never, clock: wallClock, paintCache: false, pageEngine: false });
    const view = mount(text, page.extension("json"));
    check((await page.seed(view, { prerender: seedOf(`${build.identity.key}#json`) })).kind === "none", "a lazy target's view took a prerender under the first asset's identity");
    check((await page.seed(view, { prerender: seedOf(`${lazyRecord?.identity}#json`) })).kind === "prerender", "a lazy target's view refused a prerender under the lazy file's identity");
    view.destroy();
  }
  {
    // The first worker's identity names the lazy file too: one that reports its asset's identity alone, as the worker of
    // a build with another lazy file or none would, drops the seeds taken before it was ready and passes no new one, a
    // lazy target's included; one that names this build's lazy file keeps and passes them.
    const text = "{\"a\": 1}";
    const seed = { identity: `${lazyRecord?.identity}#json`, lineCount: 1, prefix: [0, 2], pairs: [0, 266], text };
    for (const [reported, want] of [[build.identity.key, "none"], [`${build.identity.key}+${build.lazy!.sha256}`, "prerender"]] as const) {
      const worker = new FakeWorker();
      const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
      const early = mount(text, page.extension("json"));
      const view = mount(text, page.extension("json"));
      await tick();
      startUp(worker);
      const before = (await page.seed(early, { prerender: seed })).kind;
      worker.deliver({ t: "ready", identity: reported });
      const got = (await page.seed(view, { prerender: seed })).kind;
      const dropped = page.stats.seedsDroppedOnIdentity;
      check(before === "prerender" && got === want && dropped === (want === "none" ? 1 : 0) && page.status.state === "ready",
        `lazy seeds at a first worker reporting ${reported}: ${before} before ready, ${got} after, ${dropped} dropped, ${page.status.state}`);
      early.destroy();
      view.destroy();
    }
  }
  const asked: string[] = [];
  const db = {
    transaction: () => ({ objectStore: () => ({ get(key: string) {
      asked.push(key.split("\u0000")[0]!);
      const request = { result: undefined, onsuccess: null as (() => void) | null, onerror: null };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    } }) }),
  };
  const worker = new FakeWorker();
  const page = createHighlighterPage({ boot: { worker: worker as never, queue: [], db: Promise.resolve(db as never), startedAt: 0 }, clock: wallClock, pageEngine: false });
  const json = mount("{\"a\": 1}", page.extension("json", second));
  const luwu = mount("local a = 1", page.extension("luwu"));
  await page.seed(json);
  await page.seed(luwu);
  check(JSON.stringify(asked) === JSON.stringify([`${lazyRecord?.identity}#json`, `${build.identity.key}#luwu`]), `the paint cache was read under ${JSON.stringify(asked)}`);
  json.destroy();
  luwu.destroy();
}

// 14. A refused open: the view sends nothing until it opens again, with its text as it is then, when it is shown, when
// another view of its target opens on the same worker, or when the lazy file arrives; the shown refused views of a
// target open together, so the worker makes its engine once. Each refusal is reported once. Destroyed, a refused view
// still closes its document; an error other than a refusal changes nothing.
{
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  const ext = page.extension("json");
  const views = [mount("[1]", ext), mount("[2]", ext), mount("[3]", ext)];
  await tick();
  type Req = { t: string; docId: number; text?: string; target?: string };
  const reqs = () => worker.requests() as unknown as Req[];
  const ids = reqs().filter(r => r.t === "open" && r.target === "json").map(r => r.docId);
  check(ids.length === 3, `three json views opened ${ids.length} documents`);
  page.setVisible(views[2]!, false);
  const logged: unknown[][] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { logged.push(a); };
  const refuse = (docIds: readonly number[]) => { for (const docId of docIds) worker.deliver({ t: "error", docId, code: "ENG_NO_TARGET", message: "HL_LAZY_FETCH 503" }); };
  refuse(ids);
  check(logged.length === 3 && logged.every(a => String(a[0]).includes("HL_LAZY_FETCH")), `three refusals were reported ${logged.length} times`);
  let mark = reqs().length;
  views[0]!.dispatch({ changes: { from: 1, to: 2, insert: "10" } });
  views[1]!.dispatch({ changes: { from: 1, to: 2, insert: "20" } });
  views[2]!.dispatch({ changes: { from: 1, to: 2, insert: "30" } });
  await tick();
  check(reqs().length === mark, `refused views sent ${JSON.stringify(reqs().slice(mark))}`);
  const opened = (from: number) => reqs().slice(from).filter(r => r.t === "open").map(r => `${r.docId}:${r.text}`).sort().join();
  const fourth = mount("[4]", ext);
  await tick();
  const fourthId = reqs().slice(mark).find(r => r.t === "open" && r.text === "[4]")?.docId ?? -1;
  check(opened(mark) === [`${fourthId}:[4]`, `${ids[0]}:[10]`, `${ids[1]}:[20]`].sort().join() && reqs().length === mark + 3,
    `a new view of the target opened ${JSON.stringify(reqs().slice(mark))}`);
  mark = reqs().length;
  refuse([ids[0]!, ids[1]!, fourthId]);
  worker.deliver({ t: "lazy", ok: true });
  await tick();
  check(opened(mark) === [`${fourthId}:[4]`, `${ids[0]}:[10]`, `${ids[1]}:[20]`].sort().join() && reqs().length === mark + 3,
    `the lazy file's arrival opened ${JSON.stringify(reqs().slice(mark))}`);
  mark = reqs().length;
  page.setVisible(views[2]!, true);
  await tick();
  check(opened(mark) === `${ids[2]}:[30]` && reqs().length === mark + 1, `a refused view shown again sent ${JSON.stringify(reqs().slice(mark))}`);
  mark = reqs().length;
  refuse([ids[2]!]);
  views[2]!.destroy();
  check(JSON.stringify(reqs().slice(mark)) === JSON.stringify([{ t: "close", docId: ids[2] }]), `a destroyed refused view sent ${JSON.stringify(reqs().slice(mark))}`);
  mark = reqs().length;
  worker.deliver({ t: "error", docId: ids[0], code: "ENG_STALE_VERSION", message: "ENG_STALE_VERSION" });
  views[0]!.dispatch({ changes: { from: 1, to: 1, insert: "9" } });
  await tick();
  check(reqs().slice(mark).some(r => r.t === "edit" && r.docId === ids[0]), "another error stopped a view's edits");
  console.error = realError;
  for (const v of [views[0]!, views[1]!, fourth]) v.destroy();
}

// 15. A view with two opens unanswered is refused only when both are: after the first refusal a retry sends it no
// third open; after the second, the lazy file's arrival opens it once.
{
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  const ext = page.extension("json.comments");
  const view = mount("[5]", ext);
  await tick();
  type Req = { t: string; docId: number };
  const reqs = () => worker.requests() as unknown as Req[];
  const id = reqs().find(r => r.t === "open")?.docId ?? -1;
  const opensOf = () => reqs().filter(r => r.t === "open" && r.docId === id).length;
  page.setVisible(view, false);
  view.dispatch({ changes: { from: 0, insert: "a\nb\nc\n" } });
  page.setVisible(view, true);
  await tick();
  check(opensOf() === 2, `a hidden view whose edits outgrew it sent ${opensOf()} opens`);
  const realError = console.error;
  console.error = () => {};
  const refusal = { t: "error", docId: id, code: "ENG_NO_TARGET", message: "HL_LAZY_FETCH 503" };
  worker.deliver(refusal);
  const other = mount("[6]", ext);
  await tick();
  check(opensOf() === 2, `a view with an open unanswered was opened again by a retry: ${opensOf()} opens`);
  worker.deliver(refusal);
  worker.deliver({ t: "lazy", ok: true });
  await tick();
  check(opensOf() === 3, `once both opens were refused, the lazy file's arrival sent ${opensOf() - 2} opens`);
  console.error = realError;
  view.destroy();
  other.destroy();
}

// 16. The split topology: a lazy target's page grammar asks the worker for nothing and waits until the first worker has
// the lazy file, through any trigger, and then reads it, so the page's one fetch of it is an HTTP cache hit. A failed
// fetch leaves it waiting and is reported by the views' refusals alone; once the file arrives the page engine runs on
// edits.
{
  const realFetch = g["fetch"];
  const lazyUrl = (JSON.parse(build.defines["__LUWU_HL_LOADER_LAZY__"]!) as { url: string }).url;
  const fetched: string[] = [];
  g["fetch"] = async (input: string) => {
    const url = new URL(String(input), "https://hl.test/");
    fetched.push(url.pathname);
    const file = `${scratch}/out/${url.pathname.slice("/static/hl/".length)}`;
    return existsSync(file) ? new Response(new Uint8Array(readFileSync(file))) : new Response(null, { status: 404 });
  };
  const logged: unknown[][] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { logged.push(a); };
  const waitFor = async (cond: () => boolean) => { for (let i = 0; i < 300 && !cond(); i++) await tick(10); return cond(); };
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false });
  const view = mount("{\"a\": 1}", page.extension("json"));
  const prefetches = () => worker.posted.filter(m => (m as { t?: string }).t === "prefetch").length;
  const lazyFetches = () => fetched.filter(p => p === lazyUrl).length;
  const reports = () => logged.filter(a => String(a[0]).includes("page grammar")).length;
  await tick(300);
  check(prefetches() === 0, `the lazy target's page grammar asked the worker for the file ${prefetches()} times`);
  check(lazyFetches() === 0, "the page fetched the lazy file before the worker had it");
  worker.deliver({ t: "lazy", ok: false, code: "HL_LAZY_FETCH", attempts: [] });
  await tick(300);
  check(reports() === 0 && lazyFetches() === 0, `a failed fetch: ${reports()} page grammar reports, ${lazyFetches()} page fetches`);
  worker.deliver({ t: "lazy", ok: true });
  check(await waitFor(() => lazyFetches() === 1), `once the worker had the file the page fetched it ${lazyFetches()} times`);
  const stats = page.highlighter.link.stats;
  const runsBefore = stats.pageRuns;
  let edits = 0;
  const ran = await waitFor(() => { if (stats.pageRuns > runsBefore) return true; view.dispatch({ changes: { from: 1, insert: " " } }); edits++; return false; });
  check(ran && reports() === 0, `the page engine never ran on ${edits} edits; ${reports()} reports`);
  console.error = realError;
  g["fetch"] = realFetch;
  view.destroy();
}

// 17. A refused view drops the colours it carried from another target, and is plain; a refused view keeps the seeds of
// its own target, exact for its text.
{
  const { Compartment } = await import("@codemirror/state");
  const marks = (v: InstanceType<typeof EditorView>) => [...v.contentDOM.querySelectorAll("[class*=lw-r]")].map(el => el.textContent).join();
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  const text = "local a = 1\nlocal b = 2";
  const slot = new Compartment();
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc: text, extensions: [slot.of(page.extension("luau"))] }) });
  await tick();
  await page.seed(view, { prerender: build.prerender(text, { target: "luau" }).seed });
  check(marks(view) !== "", "the luau view took no seed");
  view.dispatch({ effects: slot.reconfigure(page.extension("json")) });
  await tick();
  const moved = controllerOf(view)?.docId;
  check(moved !== undefined && marks(view) !== "", `the view moved to json is ${moved} and carried ${marks(view)}`);
  const realError = console.error;
  console.error = () => {};
  worker.deliver({ t: "error", docId: moved, code: "ENG_NO_TARGET", message: "HL_LAZY_FETCH 503" });
  check(marks(view) === "", `a refused view kept another target's colours: ${marks(view)}`);
  const lazyRecord = JSON.parse(build.defines["__LUWU_HL_LOADER_LAZY__"]!) as { identity: string };
  const own = mount("{\"a\": 1}", page.extension("json"));
  await tick();
  const took = await page.seed(own, { prerender: { identity: `${lazyRecord.identity}#json`, lineCount: 1, prefix: [0, 2], pairs: [0, 266], text: "{\"a\": 1}" } });
  const ownId = controllerOf(own)?.docId;
  const ownSeeded = () => controllerOf(own)?.store.isSeed(0) === true;
  check(ownId !== moved && ownSeeded(), `the json view took no seed of its own target: ${JSON.stringify(took)}, docs ${moved} and ${ownId}`);
  worker.deliver({ t: "error", docId: ownId, code: "ENG_NO_TARGET", message: "HL_LAZY_FETCH 503" });
  check(ownSeeded(), "a refused view dropped its own target's seed");
  console.error = realError;
  view.destroy();
  own.destroy();
}

// 18. A target no asset serves is refused by name when its extension is asked for: nothing is sent and no worker
// starts, so the first worker never fetches the lazy file for it.
{
  const made: unknown[] = [];
  const realWorker = g["Worker"];
  g["Worker"] = class extends FakeWorker { constructor() { super(); made.push(this); } };
  const worker = new FakeWorker();
  const page = createHighlighterPage({ worker: worker as never, clock: wallClock, paintCache: false, pageEngine: false });
  await tick();
  const posted = worker.posted.length;
  const second = build.assetBuilds[1]!.name;
  for (const [target, asset] of [["toml", undefined], ["toml", second], ["source.json", undefined]] as const) {
    let got = "none";
    try { page.extension(target, asset); } catch (e) { got = String((e as Error)?.message ?? e); }
    check(got.startsWith("HL_NO_TARGET"), `a view of ${target} on ${asset ?? "the first asset"}: ${got}`);
  }
  await tick();
  check(worker.posted.length === posted && made.length === 0, `targets no asset serves sent ${worker.posted.length - posted} messages and started ${made.length} workers`);
  g["Worker"] = realWorker;
}

await win.happyDOM.close();
if (failures.length > 0) { for (const f of failures) console.log(`FAIL ${f}`); console.log(`PAGE UNITS FAILED (${failures.length})`); process.exit(1); }
console.log("PAGE UNITS OK");
process.exit(0);
