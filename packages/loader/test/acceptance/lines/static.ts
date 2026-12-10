import { check, findAll, type Line, parseHtml } from "../harness.ts";
import { bound, buildOnce, COMMENT_DOCUMENT, markupRoles, ROLE_DOCUMENT } from "./shared.ts";

const ANY_TEXT = [
  "",
  "local s = \"<b>&amp;</b>\" -- <tag> & 'q' \"r\"",
  "x = '\u{1F600} café 中' --[[ \t ]]",
  `local t = {${"1, ".repeat(1800)}}`,
  "end end )))( \"unterminated",
  "\n\n  \t\nlocal after = 'blank lines'\n\n",
  "--- doc with **markdown** and ```luau\n--- local x = 1\n--- ```\nreturn",
];

export const lines: Line[] = [
  {
    item: "15",
    words: "Static blocks for documentation: a prerender the documentation build can call on any text",
    needs: ["prerender"],
    async run(d) {
      const prerender = bound(d.prerender);
      for (const text of ANY_TEXT) {
        let markup: unknown;
        try {
          markup = await prerender(text);
        } catch (error) {
          check(false, `the prerender threw on ${JSON.stringify(text.slice(0, 40))}: ${error}`);
        }
        check(typeof markup === "string", `the prerender gave no markup for ${JSON.stringify(text.slice(0, 40))}`);
        const shown = markupRoles(markup, () => null).text;
        check(shown === text.replace(/\n/g, ""), `the static block for ${JSON.stringify(text.slice(0, 40))} shows other text`);
      }
    },
  },
  {
    item: "15",
    words: "the same prerender item 1's build function returns, exported on its own as well so the documentation build needs no output directory",
    needs: ["build", "prerender"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const prerender = bound(d.prerender);
      for (const text of [...ANY_TEXT, ROLE_DOCUMENT, COMMENT_DOCUMENT]) {
        const alone = await prerender(text);
        check(alone === (await out.prerender(text)), `the prerender exported on its own and the build function's differ on ${JSON.stringify(text.slice(0, 40))}`);
      }
    },
  },
  {
    item: "15",
    words: "the static block's markup and classes as a stable contract",
    needs: ["prerender", "staticBlockContract"],
    async run(d) {
      const prerender = bound(d.prerender);
      const contract = bound(d.staticBlockContract);
      for (const text of [...ANY_TEXT, ROLE_DOCUMENT, COMMENT_DOCUMENT]) contract(await prerender(text), text);
    },
  },
  {
    item: "15",
    words: "so an example is colored before \"Edit and run\" (colors from markup and classes alone, no script)",
    needs: ["prerender", "staticRoleOfClass"],
    async run(d) {
      const markup = await bound(d.prerender)(ROLE_DOCUMENT);
      const elements = findAll(parseHtml(markup), () => true);
      check(!elements.some((el) => el.tag === "script"), "the static block holds a script");
      check(!elements.some((el) => Object.keys(el.attrs).some((a) => a.startsWith("on"))), "the static block holds an event handler");
      const roles = new Set(markupRoles(markup, bound(d.staticRoleOfClass)).roles);
      for (const role of [1, 2, 6]) check(roles.has(role), `the static block has no role ${role} class (comment 1, string 2, keyword 6)`);
    },
  },
];
