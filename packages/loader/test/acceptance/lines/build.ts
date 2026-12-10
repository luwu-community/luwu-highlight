import { check, diffTrees, headerPatternMatches, type Line, NotRun, ROOT, snapshotTree } from "../harness.ts";
import { bound, buildOnce, DEFAULT_DOCUMENT, fileFor, headOf, listFiles, markupRoles, PAGE_URL, PUBLIC_PATH, requestedUrls, toolBuildOnce } from "./shared.ts";

const SWITCH_NAME = /^__LUWU_HL_(PROVIDER|TEXTMATE|ENGINE|EDITOR|LOADER)_\w+__$/;

export const lines: Line[] = [
  {
    item: "1",
    words: "given an output directory, a public path and the default document, it emits the worker chunk and assets",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { outDir, out } = await buildOnce(d, ctx);
      const seen = await headOf(ctx, "head", out.headScript, outDir);
      check(seen.workers.length >= 1, `the head script started no worker (errors: ${seen.errors.join("; ") || "none"})`);
      for (const w of seen.workers) check(fileFor(w.url, outDir), `the worker chunk ${w.url} is not in the output directory`);
      const others = requestedUrls(seen).filter((u) => !seen.workers.some((w) => w.url === u));
      check(others.length >= 1, "the head script requests no asset besides the worker chunk");
      for (const u of others) check(fileFor(u, outDir), `the head script requests ${u}, which the build did not emit`);
    },
  },
  {
    item: "1",
    words: "returns the head script, the stylesheet, the feature defines, the header rules, the identity, and a way to prerender a document",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      check(typeof out.headScript === "string" && out.headScript.trim().length > 0, "no head script");
      try {
        new Function(out.headScript);
      } catch (error) {
        check(false, `the head script does not parse as a classic script: ${error}`);
      }
      check(typeof out.stylesheet === "string", "no stylesheet");
      check(out.defines && typeof out.defines === "object" && Object.keys(out.defines).length > 0, "no feature defines");
      check(out.headerRules.length > 0, "no header rules");
      check(out.identity !== undefined && out.identity !== null && out.identity !== "", "no identity");
      check(typeof out.prerender === "function", "no way to prerender a document");
    },
  },
  {
    item: "1",
    words: "a public path",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { outDir, out } = await buildOnce(d, ctx);
      const seen = await headOf(ctx, "head", out.headScript, outDir);
      const own = requestedUrls(seen).filter((u) => new URL(u).origin === new URL(PAGE_URL).origin);
      check(own.length > 0, "the head script requests nothing");
      for (const u of own) check(new URL(u).pathname.startsWith(PUBLIC_PATH), `${u} is not under the public path ${PUBLIC_PATH}`);
    },
  },
  {
    item: "1",
    words: "a build function, not a fixed demo target: given an output directory (nothing is written inside the highlighter's own tree)",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { outDir, treeChanges } = await buildOnce(d, ctx);
      check(listFiles(outDir).length > 0, "the output directory is empty");
      check(treeChanges.length === 0, `the build wrote inside HL's tree: ${treeChanges.slice(0, 20).join(", ")}`);
    },
  },
  {
    item: "1",
    words: "the header rules (every file the head script requests has a rule, and no response gets its policy from two rules)",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { outDir, out } = await buildOnce(d, ctx);
      const rules = out.headerRules;
      const seen = await headOf(ctx, "head", out.headScript, outDir);
      for (const u of requestedUrls(seen)) {
        const url = new URL(u);
        const matching = rules.filter((r) => headerPatternMatches(r.pattern, url));
        check(matching.length > 0, `no header rule matches ${url.pathname}`);
        const policies = matching.filter((r) => Object.keys(r.headers).some((h) => h.toLowerCase() === "content-security-policy"));
        check(policies.length <= 1, `${url.pathname} takes a policy from ${policies.length} rules: ${policies.map((r) => r.pattern).join(", ")}`);
      }
    },
  },
  {
    item: "1",
    words: "the feature defines (named __LUWU_HL_<PACKAGE>_<NAME>__)",
    needs: ["build"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const bad = Object.keys(out.defines).filter((k) => !SWITCH_NAME.test(k));
      check(bad.length === 0, `defines outside the naming rule: ${bad.join(", ")}`);
    },
  },
  {
    item: "1",
    words: "a way to prerender a document",
    needs: ["build", "staticRoleOfClass"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const { out } = await buildOnce(d, ctx);
      const markup = await out.prerender(DEFAULT_DOCUMENT);
      check(typeof markup === "string", "the prerender gave no markup");
      const { text, roles } = markupRoles(markup, bound(d.staticRoleOfClass));
      check(text === DEFAULT_DOCUMENT.replace(/\n/g, ""), "the prerendered text differs from the document");
      check(roles.some((r) => r !== 0), "the prerender colors nothing");
    },
  },
  {
    item: "tools",
    words: "its tools taking the dependency root and the output folder from the caller (the output folder: nothing is written inside HL's tree)",
    needs: ["buildTool"],
    timeoutMs: 600_000,
    async run(d, ctx) {
      const tool = await toolBuildOnce(d, ctx);
      check(tool.exitCode === 0, `the build tool failed (exit ${tool.exitCode}): ${tool.output.trim().split("\n").slice(-8).join(" | ")}`);
      check(listFiles(tool.outDir).length > 0, "the build tool wrote nothing to the output folder it was given");
      check(tool.treeChanges.length === 0, `the build tool wrote inside HL's tree: ${tool.treeChanges.slice(0, 20).join(", ")}${tool.treeChanges.length > 20 ? ` and ${tool.treeChanges.length - 20} more` : ""}`);
    },
  },
  {
    item: "tools",
    words: "its tools taking the dependency root and the output folder from the caller (the dependency root: nothing is written inside HL's tree, its node_modules included)",
    needs: ["buildToolWithDependencyRoot"],
    timeoutMs: 900_000,
    async run(d, ctx) {
      const dependencyRoot = process.env.LUWU_HL_ACCEPTANCE_DEPENDENCY_ROOT;
      if (!dependencyRoot) throw new NotRun("set LUWU_HL_ACCEPTANCE_DEPENDENCY_ROOT to a folder outside HL that holds the caller's node_modules");
      const outDir = ctx.tmp("tool-deps-out");
      const skipGit = (rel: string) => rel === ".git";
      const before = snapshotTree(ROOT, skipGit);
      const run = await bound(d.buildToolWithDependencyRoot)({ outDir, dependencyRoot, env: { LUWU_HL_SCRATCH: ctx.tmp("tool-deps-scratch") } });
      const changes = diffTrees(before, snapshotTree(ROOT, skipGit));
      check(run.exitCode === 0, `the build tool failed (exit ${run.exitCode}): ${run.output.trim().split("\n").slice(-8).join(" | ")}`);
      check(listFiles(outDir).length > 0, "the build tool wrote nothing to the output folder");
      check(changes.length === 0, `the build tool wrote inside HL's tree: ${changes.slice(0, 20).join(", ")}`);
    },
  },
];
