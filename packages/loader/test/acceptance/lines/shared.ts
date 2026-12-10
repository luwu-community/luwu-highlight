import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { charsWithAncestors, check, classesOf, diffTrees, type Ctx, FakeWorker, gitBlobSha1, parseHtml, ROOT, runHeadScript, skipGitAndDependencyRoot, snapshotTree, type HeadObservation } from "../harness.ts";
import { Gap, type BuildOutput, type Driver, type PageFunction, type PageInput, type PageOutput, type Request } from "../port.ts";

export const PUBLIC_PATH = "/static/hl-acceptance/";
export const PAGE_URL = "https://hl-acceptance.test/app/index.html";
export const DEFAULT_DOCUMENT = "-- The acceptance suite's default document\nlocal greeting = \"hello\" --[[ inline ]]\nprint(greeting)\n";
export const ROLE_DOCUMENT = "local s = \"text\" -- note\nreturn s\n";
export const COMMENT_DOCUMENT = [
  "-- a line comment with \"quotes\" and local words",
  "local x = 1 -- trailing comment",
  "--[[ a block comment",
  "spanning lines with return and end ]]",
  "--[=[ a level-one block ]=] local y = 2",
  "--- A doc comment with **bold**, `code`, a [link](https://example.com) and a list:",
  "--- - item one",
  "--- # Heading",
  "--- ```luau",
  "--- local z = function() return 3 end",
  "--- ```",
  "--[[",
  "  # Markdown heading inside a block comment",
  "  * a list mark, **bold** and [text](url)",
  "```luwu",
  "local fenced = \"code\" -- a comment in fenced code",
  "```",
  "]]",
  "return x",
  "",
].join("\n");

export function bound<T>(value: T | Gap): T {
  if (value instanceof Gap) throw new Error(`unbound: ${value.text}`);
  return value;
}

// The pair's two grammar files, as the luwu target carries them; the luau target's grammar must be the included one (web-app item 5).
export function pairGrammars(driver: Driver): { luwu: string; luau: string } {
  const files = bound(driver.targetGrammars)().luwu ?? [];
  const luwu = files.filter((g) => g.scopeName === "source.luwu");
  const luau = files.filter((g) => g.scopeName === "source.luau");
  check(luwu.length === 1 && luau.length === 1, `the luwu target carries ${luwu.length} source.luwu and ${luau.length} source.luau grammar files, not one of each`);
  return { luwu: luwu[0]!.path, luau: luau[0]!.path };
}

export function blobsOf(paths: string[]): string[] {
  return paths.map((p) => gitBlobSha1(p).sha1);
}

export interface BuiltOnce {
  outDir: string;
  out: BuildOutput;
  treeChanges: string[];
}

export function buildOnce(driver: Driver, ctx: Ctx): Promise<BuiltOnce> {
  return ctx.once("build", async () => {
    const outDir = ctx.tmp("build");
    const before = snapshotTree(ROOT, skipGitAndDependencyRoot);
    const out = await bound(driver.build)({ outDir, scratchDir: ctx.tmp("build-scratch"), publicPath: PUBLIC_PATH, defaultDocument: DEFAULT_DOCUMENT });
    const treeChanges = diffTrees(before, snapshotTree(ROOT, skipGitAndDependencyRoot));
    return { outDir, out, treeChanges };
  });
}

// The page module reads the build's defines when it is first imported (loader README, "The page bundle").
export async function pageFunction(driver: Driver, ctx: Ctx): Promise<PageFunction> {
  const { out } = await buildOnce(driver, ctx);
  const page = bound(driver.page);
  await ctx.once("page-module", () => page.load(out.defines));
  return page;
}

export async function openPage(driver: Driver, ctx: Ctx, input: PageInput): Promise<PageOutput> {
  return (await pageFunction(driver, ctx)).create(input);
}

export function headOf(ctx: Ctx, key: string, source: string, outDir: string): Promise<HeadObservation> {
  return ctx.once(`head:${key}`, () => runHeadScript(source, { pageUrl: PAGE_URL, files: { publicPath: PUBLIC_PATH, outDir } }));
}

export function requestedUrls(seen: HeadObservation): string[] {
  return [...seen.workers.map((w) => w.url), ...seen.fetches, ...seen.preloads];
}

export function fileFor(href: string, outDir: string, publicPath = PUBLIC_PATH): string | null {
  const url = new URL(href);
  if (url.origin !== new URL(PAGE_URL).origin || !url.pathname.startsWith(publicPath)) return null;
  const path = join(outDir, decodeURIComponent(url.pathname.slice(publicPath.length)));
  return existsSync(path) && lstatSync(path).isFile() ? path : null;
}

export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dir);
  return out;
}

export interface ToolBuild {
  outDir: string;
  exitCode: number;
  output: string;
  treeChanges: string[];
}

export function toolBuildOnce(driver: Driver, ctx: Ctx): Promise<ToolBuild> {
  return ctx.once("tool-build", async () => {
    const outDir = ctx.tmp("tool-out");
    const scratch = ctx.tmp("tool-scratch");
    const before = snapshotTree(ROOT, skipGitAndDependencyRoot);
    const run = await bound(driver.buildTool)({ outDir, env: { LUWU_HL_SCRATCH: scratch } });
    const treeChanges = diffTrees(before, snapshotTree(ROOT, skipGitAndDependencyRoot));
    return { outDir, exitCode: run.exitCode, output: run.output, treeChanges };
  });
}

export function decodeFrom(driver: Driver, worker: FakeWorker): { all(): Request[]; since(mark: number): Request[]; mark(): number } {
  const decode = bound(driver.protocol).decoder();
  const seen: Request[] = [];
  let read = 0;
  const pull = () => {
    for (; read < worker.posted.length; read++) seen.push(...decode(worker.posted[read]));
    return seen;
  };
  return { all: () => pull().slice(), since: (mark) => pull().slice(mark), mark: () => pull().length };
}

export function sameDoc(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Innermost role per character of a CodeMirror content element, lines joined without separators.
export function viewRoles(contentDom: any, roleOf: (c: string) => number | null): { text: string; roles: number[] } {
  let text = "";
  const roles: number[] = [];
  const walk = (node: any, role: number) => {
    if (node.nodeType === 3) {
      for (const ch of node.nodeValue as string) {
        text += ch;
        roles.push(role);
      }
      return;
    }
    if (node.nodeType !== 1) return;
    let here = role;
    for (const c of Array.from(node.classList ?? []) as string[]) {
      const r = roleOf(c);
      if (r !== null) here = r;
    }
    for (const child of Array.from(node.childNodes)) walk(child, here);
  };
  for (const line of Array.from(contentDom.querySelectorAll(".cm-line"))) walk(line, 0);
  return { text, roles };
}

// Innermost role per character of static markup, newlines dropped so line markup stays the contract's choice.
export function markupRoles(markup: string, roleOf: (c: string) => number | null): { text: string; roles: number[] } {
  let text = "";
  const roles: number[] = [];
  for (const { ch, ancestors } of charsWithAncestors(parseHtml(markup))) {
    if (ch === "\n") continue;
    let role = 0;
    for (const el of ancestors) for (const c of classesOf(el)) { const r = roleOf(c); if (r !== null) role = r; }
    text += ch;
    roles.push(role);
  }
  return { text, roles };
}
