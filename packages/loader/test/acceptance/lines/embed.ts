import { check, type Line } from "../harness.ts";
import { buildOnce, headOf, requestedUrls } from "./shared.ts";

export const lines: Line[] = [
  {
    item: "14",
    words: "the head script ... opens [its paint-cache database] on every page today (control: the probe sees the open)",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { outDir, out } = await buildOnce(d, ctx);
      const seen = await headOf(ctx, "head", out.headScript, outDir);
      check(seen.workers.length >= 1, `the head script ran no further than ${seen.errors.join("; ") || "starting nothing"}; the probe cannot see it`);
      check(seen.idb.opens.length >= 1, "the head script opened no IndexedDB database without the switch");
    },
  },
  {
    item: "14",
    words: "No paint cache in an embed: a switch that keeps the head script from opening its paint-cache database",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { outDir, out } = await buildOnce(d, ctx);
      const seen = await headOf(ctx, "embed-head", out.embedHeadScript, outDir);
      check(seen.workers.length >= 1, `the switched head script started no worker (errors: ${seen.errors.join("; ") || "none"})`);
      check(seen.idb.opens.length === 0, `the switched head script opened ${seen.idb.opens.map((o) => o.name).join(", ")}`);
      check(seen.idb.deletes.length === 0, "the switched head script deleted a database");
    },
  },
  {
    item: "14",
    words: "a switch that keeps the head script from opening its paint-cache database (and nothing else: it starts the same worker and asset)",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { outDir, out } = await buildOnce(d, ctx);
      const a = await headOf(ctx, "head", out.headScript, outDir);
      const b = await headOf(ctx, "embed-head", out.embedHeadScript, outDir);
      const urls = (seen: typeof a) => requestedUrls(seen).sort().join(", ");
      check(urls(a) === urls(b), `with the switch the head script requests ${urls(b)}, without it ${urls(a)}`);
    },
  },
];
