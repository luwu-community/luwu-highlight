import { check, type Line } from "../harness.ts";
import { blobsOf, bound, buildOnce, pairGrammars } from "./shared.ts";

const JSON_TEXT = (value: unknown) => JSON.stringify(value) ?? String(value);

export const lines: Line[] = [
  {
    item: "13",
    words: "The highlighter reports, the playground checks: the build function's identity names each target's grammar files by git blob",
    needs: ["build", "targetGrammars"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const text = JSON_TEXT(out.identity);
      const pair = pairGrammars(d);
      const [luwu, luau] = blobsOf([pair.luwu, pair.luau]);
      check(text.includes(luwu!), `the identity does not name the luwu target's Luwu grammar, blob ${luwu}`);
      check(text.includes(luau!), `the identity does not name the pair's included Luau grammar, blob ${luau}, which both targets use`);
    },
  },
  {
    item: "13",
    words: "the build function's identity names each target's grammar files by git blob (the luwu target's: its two files, no other)",
    needs: ["build", "targetGrammars", "identityGrammars"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const named = bound(d.identityGrammars)(out.identity);
      const pair = pairGrammars(d);
      const want = new Set(blobsOf([pair.luwu, pair.luau]));
      const got = new Set(named.luwu ?? []);
      check(got.size === want.size && [...want].every((b) => got.has(b)), `the identity names ${[...got].join(", ") || "nothing"} for the luwu target; its grammar files are ${[...want].join(", ")}`);
      check((named.luau ?? []).length > 0, "the identity names no grammar for the luau target");
    },
  },
];
