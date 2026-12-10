import { charsWithAncestors, check, classesOf, commentFacts, findAll, FakeWorker, type Line, loadCm, mountView, type Node, NotRun, parseHtml, settle } from "../harness.ts";
import type { Driver } from "../port.ts";
import { bound, buildOnce, COMMENT_DOCUMENT, markupRoles, openPage, pairGrammars, ROLE_DOCUMENT, viewRoles } from "./shared.ts";

const COMMENT_ROLE = 1;
const innermost = (chain: number[]) => chain[chain.length - 1] ?? 0;

/*
  Item 12's third fact, character by character, against the release tokenizer:
  - inside a comment's extent, a character sits inside a comment-role element;
  - fenced code in a block comment takes the roles the same line takes as a document of its own;
  - what the grammar leaves unscoped in a block comment (a list marker's indentation, a link's brackets) takes no role.
*/
async function checkComments(d: Driver, text: string, chains: number[][], label: string, rolesAlone: (line: string) => Promise<number[]>) {
  const facts = await commentFacts(text, pairGrammars(d));
  const flat = facts.flat();
  if (!flat.some((f) => f.inside)) throw new NotRun(`${label}: the document holds no comment, so the line would prove nothing`);
  check(flat.some((f) => f.embedded) && flat.some((f) => f.inBlock && f.bare), `${label}: the release tokenizer finds no fenced code or no unscoped character in the document's block comments, so the exceptions go unchecked`);
  check(flat.length === chains.length, `${label}: the colored text differs in length from the document`);
  const chars = text.replace(/\n/g, "");
  const at = (i: number) => `${i}:${JSON.stringify(chars[i])}`;
  const outside: string[] = [];
  const colored: string[] = [];
  flat.forEach((f, i) => {
    if (f.embedded) return;
    if (f.inBlock && f.bare) {
      if (chains[i]!.length > 0) colored.push(`${at(i)}=r${chains[i]!.join(">")}`);
    } else if (f.inside && !chains[i]!.includes(COMMENT_ROLE)) outside.push(at(i));
  });
  check(outside.length === 0, `${label}: ${outside.length} of ${flat.filter((f) => f.inside && !f.embedded && !(f.inBlock && f.bare)).length} comment characters are outside a comment-role span, first ${outside.slice(0, 10).join(" ")}`);
  check(colored.length === 0, `${label}: ${colored.length} characters the grammar leaves unscoped in a block comment take a role, first ${colored.slice(0, 10).join(" ")}`);
  const fenced: string[] = [];
  let offset = 0;
  const textLines = text.split("\n");
  for (const [n, lineFacts] of facts.entries()) {
    if (lineFacts.some((f) => f.embedded)) {
      const alone = await rolesAlone(textLines[n]!);
      lineFacts.forEach((f, j) => {
        const got = innermost(chains[offset + j]!);
        if (f.embedded && got !== alone[j]) fenced.push(`${at(offset + j)} r${got} not r${alone[j]}`);
      });
    }
    offset += lineFacts.length;
  }
  check(fenced.length === 0, `${label}: fenced code in a block comment is not colored as the same code outside one: ${fenced.slice(0, 10).join(", ")}`);
}

function markupRoleChains(markup: string | Node, roleOf: (c: string) => number | null): { text: string; chains: number[][] } {
  let text = "";
  const chains: number[][] = [];
  for (const { ch, ancestors } of charsWithAncestors(typeof markup === "string" ? parseHtml(markup) : markup)) {
    if (ch === "\n") continue;
    text += ch;
    chains.push(ancestors.flatMap((el) => classesOf(el).map(roleOf).filter((r): r is number => r !== null)));
  }
  return { text, chains };
}

function viewRoleChains(contentDom: any, roleOf: (c: string) => number | null): { text: string; chains: number[][] } {
  let text = "";
  const chains: number[][] = [];
  const walk = (node: any, chain: number[]) => {
    if (node.nodeType === 3) {
      for (const ch of node.nodeValue as string) {
        text += ch;
        chains.push(chain);
      }
    } else if (node.nodeType === 1) {
      const here = [...chain, ...(Array.from(node.classList ?? []) as string[]).map(roleOf).filter((r): r is number => r !== null)];
      for (const child of Array.from(node.childNodes)) walk(child, here);
    }
  };
  for (const line of Array.from(contentDom.querySelectorAll(".cm-line"))) walk(line, []);
  return { text, chains };
}

const COMMENT_WORDS = "text inside a comment is inside a span of the comment role, except what the grammar draws otherwise on purpose: fenced code in a block comment takes code roles, and a list marker's indentation and a link's brackets take none";

export const lines: Line[] = [
  {
    item: "11",
    words: "Nothing for the product themes. Its default palettes ... ship in the build's stylesheet and the extension's base theme but never take effect in the playground: the page's role rules, from the look's tokens, outrank them (a browser line checks it)",
    notRun: "the cascade between a page's role rules and the highlighter's default palettes needs a real browser's computed styles",
    async run() {},
  },
  {
    item: "12",
    words: "a role's color is set by a plain class rule, so it also applies to a span nested in another role's span",
    notRun: "computed colors of nested spans need a real browser's cascade",
    async run() {},
  },
  {
    item: "12",
    words: "a role's color is set by a plain class rule (each colored element of the prerender carries one role class and no inline style)",
    needs: ["prerender", "staticRoleOfClass"],
    timeoutMs: 120_000,
    async run(d) {
      const roleOf = bound(d.staticRoleOfClass);
      const markup = await bound(d.prerender)(COMMENT_DOCUMENT + ROLE_DOCUMENT);
      const elements = findAll(parseHtml(markup), () => true);
      const styled = elements.filter((el) => el.attrs.style !== undefined);
      check(styled.length === 0, `${styled.length} elements carry an inline style`);
      const doubled = elements.filter((el) => classesOf(el).filter((c) => roleOf(c) !== null).length > 1);
      check(doubled.length === 0, `${doubled.length} elements carry more than one role class`);
      check(elements.some((el) => classesOf(el).some((c) => roleOf(c) !== null)), "no element carries a role class");
    },
  },
  {
    item: "12",
    words: "the highlighter's marks are never given the highest precedence",
    needs: ["page", "build", "roleOfClass"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const roleOf = bound(d.roleOfClass);
      const { state, view } = await loadCm();
      const markup = await out.prerender(ROLE_DOCUMENT);
      const page = await openPage(d, ctx, { worker: new FakeWorker() });
      const probe = state.Prec.highest(view.EditorView.decorations.of(view.Decoration.set([view.Decoration.mark({ class: "acceptance-probe" }).range(0, ROLE_DOCUMENT.length - 1)])));
      const mounted = await mountView(ROLE_DOCUMENT, [page.extension(), probe]);
      try {
        await settle();
        await page.seed(mounted.view, { prerender: markup });
        await settle();
        const marks = Array.from(mounted.view.contentDOM.querySelectorAll("*")).filter((el: any) => (Array.from(el.classList) as string[]).some((c) => roleOf(c) !== null));
        check(marks.length > 0, "no role marks were painted after seeding");
        // CodeMirror draws higher-precedence marks as the inner elements.
        const inner = marks.filter((el: any) => el.parentElement?.closest(".acceptance-probe"));
        check(inner.length === 0, `${inner.length} role marks sit inside a highest-precedence page mark, so the highlighter's marks took the highest precedence`);
        const bare = marks.filter((el: any) => !el.querySelector(".acceptance-probe"));
        check(bare.length === 0, `${bare.length} role marks hold no part of the highest-precedence page mark`);
      } finally {
        mounted.destroy();
      }
    },
  },
  {
    item: "12",
    words: `${COMMENT_WORDS} (the prerender)`,
    needs: ["prerender", "staticRoleOfClass", "targetGrammars"],
    timeoutMs: 120_000,
    async run(d) {
      const prerender = bound(d.prerender);
      const roleOf = bound(d.staticRoleOfClass);
      const { text, chains } = markupRoleChains(await prerender(COMMENT_DOCUMENT), roleOf);
      check(text === COMMENT_DOCUMENT.replace(/\n/g, ""), "the prerendered text differs from the document");
      await checkComments(d, COMMENT_DOCUMENT, chains, "prerender", async (line) => markupRoles(await prerender(line), roleOf).roles);
    },
  },
  {
    item: "12",
    words: `${COMMENT_WORDS} (a live view seeded from the prerender)`,
    needs: ["page", "build", "roleOfClass", "staticRoleOfClass", "targetGrammars"],
    dom: true,
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const roleOf = bound(d.roleOfClass);
      const page = await openPage(d, ctx, { worker: new FakeWorker() });
      const mounted = await mountView(COMMENT_DOCUMENT, [page.extension()]);
      try {
        await settle();
        await page.seed(mounted.view, { prerender: await out.prerender(COMMENT_DOCUMENT) });
        await settle();
        const { text, chains } = viewRoleChains(mounted.view.contentDOM, roleOf);
        check(text === COMMENT_DOCUMENT.replace(/\n/g, ""), "the view does not show the whole document; the line needs every line drawn");
        check(viewRoles(mounted.view.contentDOM, roleOf).roles.some((r) => r !== 0), "seeding painted nothing");
        await checkComments(d, COMMENT_DOCUMENT, chains, "seeded view", async (line) => markupRoles(await out.prerender(line), bound(d.staticRoleOfClass)).roles);
      } finally {
        mounted.destroy();
      }
    },
  },
];
