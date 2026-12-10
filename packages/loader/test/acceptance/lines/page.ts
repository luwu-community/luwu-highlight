import { check, type Ctx, FakeClock, fakeIndexedDb, FakeWorker, type IdbRecord, type Line, loadCm, mountView, NotRun, settle } from "../harness.ts";
import type { Driver, Request } from "../port.ts";
import { bound, buildOnce, decodeFrom, markupRoles, openPage, pageFunction, sameDoc, viewRoles } from "./shared.ts";

const TEXTS = ["local alpha = 1 -- first view\n", "local beta = \"two\" -- second view\nreturn beta\n", "-- third\nprint(3)\n", "local d = 4\n", "local e = 5\n", "local f = 6\n", "local g = 7\n", "local h = 8\n"];
// Long enough that the hidden edits stay smaller than the document.
const HIDDEN_TEXT = Array.from({ length: 40 }, (_, i) => `local v${i} = ${i}\n`).join("");
const opens = (rs: Request[]) => rs.filter((r) => r.kind === "open");
const closes = (rs: Request[]) => rs.filter((r) => r.kind === "close");
const forDoc = (rs: Request[], doc: unknown) => rs.filter((r) => r.doc !== undefined && sameDoc(r.doc, doc));
const noFailure = (value: unknown) => value === null || value === undefined || value === "" || value === 0 || value === false;
const lineCount = (text: string) => text.split("\n").length;
const wallWait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function openFor(rs: Request[], text: string, index: number): Request {
  const withText = opens(rs).filter((r) => r.text === text);
  const found = withText.length > 0 ? withText[0] : opens(rs)[index];
  check(found, `no open request for view ${index + 1}`);
  return found;
}

// loader README, "The paint cache": a record follows a second of wall time after settled, every line exact, nothing queued.
const quietSecond = async () => {
  await wallWait(1500);
  await settle(8);
};

async function cacheScene(d: Driver, ctx: Ctx, texts: string[]) {
  const record: IdbRecord = { opens: [], deletes: [], puts: [], touched: false };
  const g = globalThis as any;
  const hadIdb = "indexedDB" in g;
  const savedIdb = g.indexedDB;
  g.indexedDB = fakeIndexedDb(record, (run) => setTimeout(run, 0));
  const worker = new FakeWorker();
  const requests = decodeFrom(d, worker);
  const protocol = bound(d.protocol);
  const entry = bound(d.cacheEntryText);
  const views: Awaited<ReturnType<typeof mountView>>[] = [];
  const close = () => {
    for (const v of views) v.destroy();
    if (hadIdb) g.indexedDB = savedIdb;
    else delete g.indexedDB;
  };
  try {
    const page = await openPage(d, ctx, { worker });
    for (const text of texts) views.push(await mountView(text, [page.extension()]));
    await settle();
    for (const v of views) await page.seed(v.view, {});
    const docs = texts.map((text, i) => ({ text, open: openFor(requests.all(), text, i) }));
    return {
      docs,
      send: (doc: (typeof docs)[number], statesOnly: boolean) => worker.deliver(protocol.batch(doc.open.doc, doc.open.version, lineCount(doc.text), { statesOnly })),
      settle: (doc: (typeof docs)[number]) => worker.deliver(protocol.settled(doc.open.doc, doc.open.version, lineCount(doc.text))),
      records: (text: string) => record.puts.filter((p) => entry(p) === text).length,
      foreign: (known: string[]) => record.puts.filter((p) => entry(p) !== null && !known.includes(entry(p)!)).length,
      opened: () => record.opens.map((o) => o.name).join(", ") || "none",
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

export const lines: Line[] = [
  {
    item: "2",
    words: "a page function, not a page: given the worker the head script started, it returns the CodeMirror extension",
    needs: ["page", "build"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { state } = await loadCm();
      const editorsBefore = (globalThis as any).document.querySelectorAll(".cm-editor").length;
      const page = await openPage(d, ctx, { worker: new FakeWorker() });
      const editorState = state.EditorState.create({ doc: TEXTS[0], extensions: [page.extension()] });
      check(editorState.doc.toString() === TEXTS[0], "an editor state with the extension lost its text");
      check((globalThis as any).document.querySelectorAll(".cm-editor").length === editorsBefore, "the page function created a view; the page creates and owns the views");
    },
  },
  {
    item: "2",
    words: "a way to seed colors from the prerender ... after a view exists",
    needs: ["page", "build", "roleOfClass", "staticRoleOfClass"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const roleOf = bound(d.roleOfClass);
      const text = TEXTS[1]!;
      const markup = await out.prerender(text);
      const page = await openPage(d, ctx, { worker: new FakeWorker() });
      const mounted = await mountView(text, [page.extension()]);
      try {
        await settle();
        await page.seed(mounted.view, { prerender: markup });
        await settle();
        const painted = viewRoles(mounted.view.contentDOM, roleOf);
        const expected = markupRoles(markup, bound(d.staticRoleOfClass));
        check(painted.text === expected.text, "the view's text and the prerender's text differ");
        check(painted.roles.some((r) => r !== 0), "seeding painted no color while the worker was silent");
        check(painted.roles.join() === expected.roles.join(), "the seeded colors differ from the prerender's");
      } finally {
        mounted.destroy();
      }
    },
  },
  {
    item: "2",
    words: "a way to seed colors from ... the paint cache after a view exists",
    notRun: "needs IndexedDB holding a cache entry the page wrote: a real browser (Bun has no IndexedDB, and a fake one would design the cache's reads)",
    async run() {},
  },
  {
    item: "2",
    words: "the guess switch",
    needs: ["page", "build", "protocol"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const worker = new FakeWorker();
      const page = await openPage(d, ctx, { worker });
      const requests = decodeFrom(d, worker);
      const mounted = await mountView(TEXTS[0]!, [page.extension()]);
      try {
        await settle();
        const doc = openFor(requests.all(), TEXTS[0]!, 0).doc;
        let mark = requests.mark();
        page.setGuess(false);
        await settle();
        check(forDoc(requests.since(mark), doc).some((r) => r.guess === false), "turning the guess switch off told the view's document nothing");
        mark = requests.mark();
        page.setGuess(true);
        await settle();
        check(forDoc(requests.since(mark), doc).some((r) => r.guess === true), "turning the guess switch on told the view's document nothing");
      } finally {
        mounted.destroy();
      }
    },
  },
  {
    item: "2",
    words: "its status and failure code",
    needs: ["page", "build"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const worker = new FakeWorker();
      const page = await openPage(d, ctx, { worker });
      const mounted = await mountView(TEXTS[0]!, [page.extension()]);
      try {
        await settle();
        check(page.status() !== undefined && page.status() !== null, "no status");
        const before = page.failure();
        check(noFailure(before), `a failure code before anything failed: ${JSON.stringify(before)}`);
        const statusBefore = JSON.stringify(page.status());
        worker.fail("acceptance: the worker failed");
        await settle();
        check(!noFailure(page.failure()), "no failure code after the worker failed");
        check(JSON.stringify(page.status()) !== statusBefore, "the status did not change when the worker failed");
      } finally {
        mounted.destroy();
      }
    },
  },
  {
    item: "3",
    words: "Each view's plugin opens its own document in the worker and closes it when the view is destroyed",
    needs: ["highlighter", "protocol"],
    dom: true,
    async run(d) {
      const worker = new FakeWorker();
      const hl = bound(d.highlighter)({ worker });
      const requests = decodeFrom(d, worker);
      const a = await mountView(TEXTS[0]!, [hl.extension()]);
      const b = await mountView(TEXTS[1]!, [hl.extension()]);
      try {
        await settle();
        const docA = openFor(requests.all(), TEXTS[0]!, 0).doc;
        const docB = openFor(requests.all(), TEXTS[1]!, 1).doc;
        check(docA !== undefined && !sameDoc(docA, docB), "the two views did not open two documents");
        let mark = requests.mark();
        a.destroy();
        await settle();
        const afterA = closes(requests.since(mark));
        check(afterA.some((r) => sameDoc(r.doc, docA)), "destroying the first view did not close its document");
        check(!afterA.some((r) => sameDoc(r.doc, docB)), "destroying the first view closed the second view's document");
        mark = requests.mark();
        b.destroy();
        await settle();
        check(closes(requests.since(mark)).some((r) => sameDoc(r.doc, docB)), "destroying the second view did not close its document");
      } finally {
        a.destroy();
        b.destroy();
      }
    },
  },
  {
    item: "3",
    words: "Many views on one worker ... The playground keeps up to 8 open",
    needs: ["highlighter", "protocol"],
    dom: true,
    async run(d) {
      const worker = new FakeWorker();
      const hl = bound(d.highlighter)({ worker });
      const requests = decodeFrom(d, worker);
      const views = [];
      try {
        for (const text of TEXTS) views.push(await mountView(text, [hl.extension()]));
        await settle();
        const docs = TEXTS.map((text, i) => openFor(requests.all(), text, i).doc);
        check(new Set(docs.map((x) => JSON.stringify(x))).size === 8, "eight views did not open eight documents");
        const mark = requests.mark();
        for (const v of views) v.destroy();
        await settle();
        const closed = closes(requests.since(mark));
        for (const [i, doc] of docs.entries()) check(closed.some((r) => sameDoc(r.doc, doc)), `view ${i + 1}'s document was not closed`);
      } finally {
        for (const v of views) v.destroy();
      }
    },
  },
  {
    item: "3",
    words: "Required: a hidden view asks the worker for nothing ... A hidden view sends no message at all: an edit that reaches it (a rename across files, a settings change) is composed into one pending change",
    needs: ["highlighter", "protocol"],
    dom: true,
    async run(d) {
      const worker = new FakeWorker();
      const hl = bound(d.highlighter)({ worker });
      const mounted = await mountView(HIDDEN_TEXT, [hl.extension()]);
      try {
        await settle();
        const sentBefore = worker.posted.length;
        mounted.parent.style.display = "none";
        hl.setVisible(mounted.view, false);
        mounted.view.dispatch({ changes: [{ from: 6, to: 8, insert: "renamed" }] });
        mounted.view.dispatch({ changes: { from: mounted.view.state.doc.length, insert: "-- more\n" } });
        hl.setGuess(false);
        await settle();
        const sent = worker.posted.slice(sentBefore);
        check(sent.length === 0, `the hidden view sent ${sent.length} messages: ${JSON.stringify(sent).slice(0, 160)}`);
      } finally {
        mounted.destroy();
      }
    },
  },
  {
    item: "3",
    words: "the view sends that one change when it is shown, then asks for what is on screen, so a hidden document costs the worker no work and the channel one message",
    needs: ["highlighter", "protocol"],
    dom: true,
    async run(d) {
      const worker = new FakeWorker();
      const hl = bound(d.highlighter)({ worker });
      const requests = decodeFrom(d, worker);
      const text = HIDDEN_TEXT;
      const mounted = await mountView(text, [hl.extension()]);
      try {
        await settle();
        const doc = openFor(requests.all(), text, 0).doc;
        mounted.parent.style.display = "none";
        hl.setVisible(mounted.view, false);
        mounted.view.dispatch({ changes: [{ from: 6, to: 8, insert: "renamed" }] });
        mounted.view.dispatch({ changes: { from: mounted.view.state.doc.length, insert: "-- more\n" } });
        hl.setGuess(false);
        await settle();
        const sentBefore = worker.posted.length;
        const mark = requests.mark();
        mounted.parent.style.display = "";
        hl.setVisible(mounted.view, true);
        await settle();
        const now = mounted.view.state.doc.toString();
        check(worker.posted.length - sentBefore === 1, `showing the view sent ${worker.posted.length - sentBefore} messages, not one`);
        const [one] = forDoc(requests.since(mark), doc);
        check(one, "the one message is not about the view's document");
        if (one.kind === "open") check(one.text === now, "the view sent its document again with other text");
        else check(one.applyTo?.(text) === now, `the one ${one.kind} does not carry the hidden edits: the worker would hold other text`);
        check(one.viewport !== undefined, `the one ${one.kind} does not ask for what is on screen`);
        check(one.guess === false, "the guess switch turned off while hidden did not reach the view");
      } finally {
        mounted.destroy();
      }
    },
  },
  {
    item: "3",
    words: "Required: ... the guess switch reaches every view",
    needs: ["highlighter", "protocol"],
    dom: true,
    async run(d) {
      const worker = new FakeWorker();
      const hl = bound(d.highlighter)({ worker });
      const requests = decodeFrom(d, worker);
      const views = [];
      try {
        for (const text of TEXTS.slice(0, 3)) views.push(await mountView(text, [hl.extension()]));
        await settle();
        const docs = TEXTS.slice(0, 3).map((text, i) => openFor(requests.all(), text, i).doc);
        const mark = requests.mark();
        hl.setGuess(false);
        await settle();
        const told = requests.since(mark).filter((r) => r.guess === false);
        for (const [i, doc] of docs.entries()) check(told.some((r) => sameDoc(r.doc, doc)), `the guess switch did not reach view ${i + 1}`);
        const later = requests.mark();
        views.push(await mountView(TEXTS[3]!, [hl.extension()]));
        await settle();
        const since = requests.since(later);
        const open = opens(since)[0];
        check(open, "the view built after the switch opened no document");
        const off = open.guess === false || forDoc(since, open.doc).some((r) => r.guess === false);
        check(off, "a view built after the guess switch was turned off opened with guesses on");
      } finally {
        for (const v of views) v.destroy();
      }
    },
  },
  {
    item: "6",
    words: "One active-time clock, handed in by the host, instead of the highlighter's own copy: its start-up deadline today runs on wall time",
    needs: ["page", "build"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const pages = await pageFunction(d, ctx);
      const realSetTimeout = globalThis.setTimeout;
      const wallLong: number[] = [];
      (globalThis as any).setTimeout = (run: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
        if ((ms ?? 0) >= 1000) {
          wallLong.push(ms!);
          return realSetTimeout(() => run(...rest), 0);
        }
        return realSetTimeout(run, ms, ...rest);
      };
      const clock = new FakeClock();
      const worker = new FakeWorker();
      let mounted: Awaited<ReturnType<typeof mountView>> | undefined;
      try {
        const page = pages.create({ worker, clock });
        mounted = await mountView(TEXTS[0]!, [page.extension()]);
        await settle(8);
        const before = JSON.stringify([page.status(), page.failure()]);
        check(clock.armed.length > 0, "the page armed nothing on the host's clock");
        await settle(8);
        check(JSON.stringify([page.status(), page.failure()]) === before, `the status or failure code changed while the host's clock stood still and wall-time timers ran (${wallLong.length} long wall timers)`);
        clock.advance(10 * 60_000);
        await settle(4);
        check(JSON.stringify([page.status(), page.failure()]) !== before, "ten minutes on the host's clock with a silent worker changed neither the status nor the failure code");
      } finally {
        globalThis.setTimeout = realSetTimeout;
        mounted?.destroy();
      }
    },
  },
  {
    item: "9",
    words: "It needs from the highlighter only that a second document opens and closes on the worker without touching the first",
    needs: ["highlighter", "protocol"],
    dom: true,
    async run(d) {
      const worker = new FakeWorker();
      const hl = bound(d.highlighter)({ worker });
      const requests = decodeFrom(d, worker);
      const first = await mountView(TEXTS[1]!, [hl.extension()]);
      try {
        await settle();
        const docA = openFor(requests.all(), TEXTS[1]!, 0).doc;
        const html = first.view.contentDOM.innerHTML;
        const textBefore = first.view.state.doc.toString();
        const mark = requests.mark();
        const second = await mountView(TEXTS[2]!, [hl.extension()]);
        await settle();
        second.destroy();
        await settle();
        const during = requests.since(mark);
        const docB = opens(during)[0]?.doc;
        check(docB !== undefined, "the second view opened no document");
        check(closes(during).some((r) => sameDoc(r.doc, docB)), "the second document was not closed");
        const touching = forDoc(during, docA);
        check(touching.length === 0, `opening and closing the second document sent ${touching.map((r) => r.kind).join(", ")} for the first`);
        check(first.view.contentDOM.innerHTML === html && first.view.state.doc.toString() === textBefore, "the first view changed");
      } finally {
        first.destroy();
      }
    },
  },
  {
    item: "9",
    words: "A far jump redraws about 62 lines in one task ... the browser suite reports far jumps as failures of the limit",
    notRun: "real timing at 6x CPU throttling in a real browser (web-app spec, \"Acceptance\", the limit)",
    async run() {},
  },
  {
    item: "17",
    words: "A worker message about one document acts on that document only ... the page function routes settled by document",
    needs: ["page", "build", "protocol"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const worker = new FakeWorker();
      const page = await openPage(d, ctx, { worker });
      const requests = decodeFrom(d, worker);
      const a = await mountView(TEXTS[0]!, [page.extension()]);
      const b = await mountView(TEXTS[1]!, [page.extension()]);
      try {
        await settle();
        const openA = openFor(requests.all(), TEXTS[0]!, 0);
        const openB = openFor(requests.all(), TEXTS[1]!, 1);
        const heard = { a: 0, b: 0 };
        page.onSettled(a.view, () => heard.a++);
        page.onSettled(b.view, () => heard.b++);
        worker.deliver(bound(d.protocol).settled(openB.doc, openB.version, lineCount(TEXTS[1]!)));
        await settle();
        check(heard.a === 0, "the second document settling reached the first view");
        worker.deliver(bound(d.protocol).settled(openA.doc, openA.version, lineCount(TEXTS[0]!)));
        await settle();
        if (heard.a === 0 && heard.b === 0) throw new NotRun("the page passed on no settled reply here, so routing cannot be told apart");
        check(heard.a > 0, "the first document settling did not reach the first view");
        check(heard.b === 1, `the second view heard ${heard.b} settled replies for one of its own`);
      } finally {
        a.destroy();
        b.destroy();
      }
    },
  },
  {
    item: "17",
    words: "the page function routes settled by document (a document settled with exact spans on every line writes one paint-cache record, its own)",
    needs: ["page", "build", "protocol", "cacheEntryText"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const scene = await cacheScene(d, ctx, [TEXTS[0]!]);
      try {
        const [a] = scene.docs;
        scene.send(a!, false);
        scene.settle(a!);
        await quietSecond();
        const own = scene.records(TEXTS[0]!);
        check(own === 1, `the settled document wrote ${own} paint-cache records, not one (databases opened: ${scene.opened()})`);
        check(scene.foreign([TEXTS[0]!]) === 0, "a record was written for text no view holds");
      } finally {
        scene.close();
      }
    },
  },
  {
    item: "17",
    words: "with several views, or the warm-up's throwaway view, one document settling must not start another's cache write",
    needs: ["page", "build", "protocol", "cacheEntryText"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const scene = await cacheScene(d, ctx, [TEXTS[0]!, TEXTS[1]!]);
      try {
        const [a, b] = scene.docs;
        scene.send(a!, false);
        scene.send(b!, false);
        scene.settle(b!);
        await quietSecond();
        check(scene.records(TEXTS[0]!) === 0, "the second document settling wrote a paint-cache record for the first");
        scene.settle(a!);
        await quietSecond();
        if (scene.records(TEXTS[0]!) === 0) throw new NotRun(`the first document wrote no record after its own settled either (databases opened: ${scene.opened()}), so routing cannot be told apart`);
      } finally {
        scene.close();
      }
    },
  },
  {
    item: "17",
    words: "a worker message about one document acts on that document only (a states-only batch leaves its lines waiting, so settled writes no record)",
    needs: ["page", "build", "protocol", "cacheEntryText"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const scene = await cacheScene(d, ctx, [TEXTS[0]!]);
      try {
        const [a] = scene.docs;
        scene.send(a!, true);
        scene.settle(a!);
        await quietSecond();
        check(scene.records(TEXTS[0]!) === 0, "a document whose lines had only a states-only batch wrote a paint-cache record");
        scene.send(a!, false);
        scene.settle(a!);
        await quietSecond();
        if (scene.records(TEXTS[0]!) === 0) throw new NotRun(`the exact batch wrote no record either (databases opened: ${scene.opened()}), so the states-only case cannot be told apart`);
      } finally {
        scene.close();
      }
    },
  },
];
