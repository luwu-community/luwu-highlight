import { readFileSync } from "node:fs";
import { check, FakeWorker, gitBlobSha1, type Line, mountView, NotRun, settle } from "../harness.ts";
import type { Request } from "../port.ts";
import { blobsOf, bound, buildOnce, decodeFrom, fileFor, headOf, openPage, pairGrammars, requestedUrls, sameDoc } from "./shared.ts";

const LUWU_TEXT = "local a = 1 -- luwu tab\n";
const LUAU_TEXT = "local b: number = 2 -- luau tab\n";
const LUA_TEXT = "local c = 3 -- lua tab\n";
const namesLuau = (r: Request) => r.target === "luau";

export const lines: Line[] = [
  {
    item: "5",
    words: "A target per view: the page shows .luwu tabs with the luwu target and .luau and .lua tabs with the luau target, side by side",
    needs: ["page", "build", "protocol"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const worker = new FakeWorker();
      const page = await openPage(d, ctx, { worker });
      const requests = decodeFrom(d, worker);
      const luwu = await mountView(LUWU_TEXT, [page.extension("luwu")]);
      const luau = await mountView(LUAU_TEXT, [page.extension("luau")]);
      try {
        await settle();
        const all = requests.all();
        const openLuwu = all.find((r) => r.kind === "open" && r.text === LUWU_TEXT);
        const openLuau = all.find((r) => r.kind === "open" && r.text === LUAU_TEXT);
        check(openLuwu && openLuau, "the two views did not each open a document carrying its text");
        check(!sameDoc(openLuwu.doc, openLuau.doc), "the two views share one document");
        check(openLuwu.target === "luwu", `the .luwu view's document has target ${JSON.stringify(openLuwu.target)}`);
        check(openLuau.target === "luau", `the .luau view's document has target ${JSON.stringify(openLuau.target)}`);
        check(!all.some((r) => r.kind === "close"), "a document was closed while both views were open");
      } finally {
        luwu.destroy();
        luau.destroy();
      }
    },
  },
  {
    item: "5",
    words: "the luau target is fetched when the first .luau or .lua tab opens ... adding the second one to a running worker",
    needs: ["page", "build", "protocol"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const worker = new FakeWorker();
      const page = await openPage(d, ctx, { worker });
      const requests = decodeFrom(d, worker);
      const views = [await mountView(LUWU_TEXT, [page.extension("luwu")])];
      try {
        await settle();
        check(!requests.all().some(namesLuau), "the worker was asked for the luau target before any .luau or .lua tab opened");
        let mark = requests.mark();
        views.push(await mountView(LUAU_TEXT, [page.extension("luau")]));
        await settle();
        check(requests.since(mark).some((r) => r.kind === "open" && namesLuau(r)), "the first .luau tab did not bring the luau target to the running worker");
        mark = requests.mark();
        views.push(await mountView(LUA_TEXT, [page.extension("luau")]));
        await settle();
        check(requests.since(mark).some((r) => r.kind === "open" && namesLuau(r) && r.text === LUA_TEXT), "the .lua tab did not open with the luau target");
        check(!worker.terminated, "adding the luau target replaced the running worker");
      } finally {
        for (const v of views) v.destroy();
      }
    },
  },
  {
    item: "5",
    words: "The luau target's grammar is the listed pair's own included Luau grammar, the one the luwu target already carries ... a Luau grammar from another commit is never used (the grammar targets config)",
    needs: ["targetGrammars"],
    async run(d) {
      const luau = bound(d.targetGrammars)().luau;
      if (!luau) throw new NotRun("the grammar targets config lists no luau target, so its grammar is not recorded there; the identity line below checks it once the build function is named");
      const pair = pairGrammars(d);
      const carried = gitBlobSha1(pair.luau);
      const own = new Set(blobsOf([pair.luwu, pair.luau]));
      const included = luau.filter((g) => g.scopeName === "source.luau");
      check(included.length > 0, "the luau target lists no source.luau grammar");
      for (const g of luau) {
        const blob = gitBlobSha1(g.path);
        check(own.has(blob.sha1), `the luau target's ${g.scopeName} grammar is blob ${blob.sha1} (${blob.bytes} bytes), a file the pair does not carry; the pair's included Luau grammar is ${carried.sha1} (${carried.bytes} bytes)`);
      }
      for (const g of included) check(gitBlobSha1(g.path).sha1 === carried.sha1, `the luau target's source.luau grammar is not the pair's included one, blob ${carried.sha1}`);
    },
  },
  {
    item: "5",
    words: "The luau target's grammar is the listed pair's own included Luau grammar ... a Luau grammar from another commit is never used (as the build's identity names it)",
    needs: ["build", "targetGrammars", "identityGrammars"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const named = bound(d.identityGrammars)(out.identity).luau ?? [];
      const pair = pairGrammars(d);
      const carried = gitBlobSha1(pair.luau).sha1;
      const own = new Set(blobsOf([pair.luwu, pair.luau]));
      check(named.includes(carried), `the identity's luau target names ${named.join(", ") || "nothing"}, not the pair's included Luau grammar ${carried}`);
      const foreign = named.filter((b) => !own.has(b));
      check(foreign.length === 0, `the identity's luau target names grammar blobs the pair does not carry: ${foreign.join(", ")}`);
    },
  },
  {
    item: "5",
    words: "The luwu target is the only one on the critical path (the head script requests nothing for the luau target)",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { outDir, out } = await buildOnce(d, ctx);
      const seen = await headOf(ctx, "head", out.headScript, outDir);
      for (const u of requestedUrls(seen)) {
        const path = fileFor(u, outDir);
        if (!path) continue;
        const body = readFileSync(path, "latin1");
        check(!body.includes("source.luau") || body.includes("source.luwu"), `the head script requests ${u}, which carries the luau target without the luwu one`);
      }
    },
  },
  {
    item: "5",
    words: "with no .luau or .lua tab open, the page fetches nothing and runs nothing for the luau target: its start-up bytes and timings equal a build that has no luau target at all",
    notRun: "start-up bytes and timings in a real browser: the web app's browser suite",
    async run() {},
  },
  {
    item: "5",
    words: "opening the first such tab never delays typing in it, and its colors arrive without a wait the user would notice",
    notRun: "real timing in a real browser, and the number is Open in the spec (\"Luwu first\")",
    async run() {},
  },
];
