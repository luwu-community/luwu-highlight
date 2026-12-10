// The one place public names are bound. Each name cites the README it was learned from; never from src.
import { join } from "node:path";
import { check, FakeClock, makeTmp, readJson, removeTree, ROOT, runProcess } from "./harness.ts";
import { Gap, type Driver, type Request } from "./port.ts";

const CODEMIRROR = "@luwu/highlight-codemirror";
const LOADER_BUILD = "@luwu/highlight-loader/build";
const LOADER_PAGE = "@luwu/highlight-loader/page";
const BUILD_TOOL = join(ROOT, "packages/loader/tools/build.ts");
const ENTITY = { "&amp;": "&", "&lt;": "<", "&gt;": ">" } as Record<string, string>;

// packages/engine/README.md, "Messages": each splice in the lines the previous one left.
function applySplices(text: string, changes: { from: number; oldTo: number; lines: string[] }[]): string {
  const lines = text.split("\n");
  for (const c of changes) lines.splice(c.from, c.oldTo - c.from, ...c.lines);
  return lines.join("\n");
}

// packages/loader/README.md, "Prerender and static blocks": the static block's markup contract.
function checkStaticBlock(markup: string, text: string): void {
  const block = /^<pre ([^>]*)>([\s\S]*)<\/pre>$/.exec(markup);
  check(block, `not one <pre> block: ${markup.slice(0, 80)}`);
  const attrs = Object.fromEntries([...block[1]!.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  check(block[1]!.replace(/[\w-]+="[^"]*"/g, "").trim() === "", `the block's attributes are not all name="value": ${block[1]}`);
  check(attrs.class === "lw-static", `the block's class is ${JSON.stringify(attrs.class)}, not lw-static`);
  check(attrs["data-lw-target"] === "luwu" || attrs["data-lw-target"] === "luau", `data-lw-target is ${JSON.stringify(attrs["data-lw-target"])}`);
  check(!!attrs["data-lw-identity"], "the block has no data-lw-identity");
  const extra = Object.keys(attrs).filter((a) => !["class", "data-lw-target", "data-lw-identity"].includes(a));
  check(extra.length === 0, `the block carries other attributes: ${extra.join(", ")}`);
  let shown = "";
  const escaped = (raw: string, where: string) => {
    check(!/[<>]/.test(raw), `${where} holds a raw < or >: ${JSON.stringify(raw.slice(0, 40))}`);
    check(!/&(?!amp;|lt;|gt;)/.test(raw), `${where} holds an & that is not &amp;, &lt; or &gt;: ${JSON.stringify(raw.slice(0, 40))}`);
    return raw.replace(/&amp;|&lt;|&gt;/g, (e) => ENTITY[e]!);
  };
  const inner = block[2]!;
  const part = /<span class="r(?:10|[1-9])">([^<]+)<\/span>|([^<]+)|(<[^>]*>?)/g;
  for (const m of inner.matchAll(part)) {
    check(m[3] === undefined, `the inner markup holds ${JSON.stringify(m[3])}, which is neither text nor a role span`);
    if (m[1] !== undefined) {
      check(!m[1].includes("\n"), `a span crosses a line break: ${JSON.stringify(m[1].slice(0, 40))}`);
      shown += escaped(m[1], "a span");
    } else shown += escaped(m[2]!, "the text");
  }
  check(shown === text.replace(/\r\n?/g, "\n"), `the block shows ${JSON.stringify(shown.slice(0, 60))}, not the text`);
}

export async function realDriver(): Promise<Driver> {
  const codemirror: any = await import(CODEMIRROR).catch((error) => ({ importError: error }));
  let prerenderer: Promise<any> | undefined;
  let pageModule: any;
  const scratch: string[] = [];
  process.on("exit", () => scratch.forEach((dir) => removeTree(dir)));
  return {
    // packages/codemirror/README.md, "Usage": createHighlighter gives extension(target?), setGuess, setVisible for the views of one worker.
    highlighter:
      typeof codemirror.createHighlighter === "function"
        ? ({ worker }) => codemirror.createHighlighter({ worker })
        : new Gap(`${CODEMIRROR} does not export createHighlighter (${codemirror.importError ?? "missing"})`),

    // packages/codemirror/README.md, "Contract for the page's colours": .lw-rN; packages/loader/README.md, "Prerender and static blocks": .rN.
    roleOfClass: (className) => {
      const match = /^lw-r(\d+)$/.exec(className);
      return match ? Number(match[1]) : null;
    },
    staticRoleOfClass: (className) => {
      const match = /^r(\d+)$/.exec(className);
      return match ? Number(match[1]) : null;
    },

    // packages/provider/README.md, "Asset G": asset-g.config.json lists the targets and their grammars.
    targetGrammars: () => {
      const config = readJson(join(ROOT, "packages/provider/asset-g.config.json"));
      const out: Record<string, { scopeName: string; path: string }[]> = {};
      for (const [name, target] of Object.entries<any>(config.targets ?? {})) out[name] = (target.grammars ?? []).map((g: any) => ({ scopeName: g.scopeName, path: join(ROOT, "packages/provider", g.path) }));
      return out;
    },

    // packages/loader/README.md, "The build tool": --out dir and --deps node_modules.
    buildTool: ({ outDir, env }) => runProcess(process.execPath, [BUILD_TOOL, "--out", outDir], { cwd: ROOT, env, timeoutMs: 600_000 }),
    buildToolWithDependencyRoot: ({ outDir, dependencyRoot, env }) => runProcess(process.execPath, [BUILD_TOOL, "--out", outDir, "--deps", dependencyRoot], { cwd: ROOT, env, timeoutMs: 900_000 }),

    // packages/loader/README.md, "The build function": buildHighlighter and HighlighterBuild.
    build: async ({ outDir, scratchDir, publicPath, defaultDocument }) => {
      const { buildHighlighter } = await import(LOADER_BUILD);
      const hl = await buildHighlighter({ outDir, scratchDir, publicPath, defaultDocument });
      return {
        headScript: hl.head?.script,
        embedHeadScript: hl.headWithoutPaintCache?.script,
        stylesheet: hl.stylesheet,
        defines: hl.defines,
        headerRules: (hl.headers ?? []).map((r: any) => ({ pattern: r.path, headers: r.headers })),
        identity: hl.identity,
        prerender: (text: string) => hl.prerender(text).block,
      };
    },

    // packages/loader/README.md, "Prerender and static blocks": createPrerenderer, the same prerender with no output folder.
    prerender: async (text) => {
      prerenderer ??= import(LOADER_BUILD).then(({ createPrerenderer }) => {
        const scratchDir = makeTmp("prerender");
        scratch.push(scratchDir);
        return createPrerenderer({ scratchDir });
      });
      return (await prerenderer).prerender(text).block;
    },

    // packages/loader/README.md, "The build function": identity.grammars[target] lists GrammarIdentity with gitBlob.
    identityGrammars: (identity: any) => Object.fromEntries(Object.entries<any[]>(identity?.grammars ?? {}).map(([target, files]) => [target, files.map((g) => g.gitBlob)])),

    // packages/loader/README.md, "The page bundle" and "The page function": defines as globals first, then createHighlighterPage.
    page: {
      async load(defines) {
        for (const [name, value] of Object.entries(defines)) (globalThis as any)[name] = JSON.parse(value);
        pageModule = await import(LOADER_PAGE);
      },
      create({ worker, clock }) {
        check(pageModule, "the page module was imported before the build's defines were set");
        // The page-side engine loads its grammar from a served build, and these lines serve none.
        const hl = pageModule.createHighlighterPage({ worker, clock: clock ?? new FakeClock(), pageEngine: false });
        return {
          extension: (target) => hl.extension(target),
          seed: (view, { prerender }) => hl.seed(view, prerender === undefined ? {} : { prerender }),
          setGuess: (on) => hl.setGuess(on),
          setVisible: (view, visible) => hl.setVisible(view, visible),
          onSettled: (view, listener) => hl.onSettled(view, listener),
          status: () => hl.status,
          failure: () => hl.failure,
        };
      },
    },

    // packages/codemirror/README.md, "Messages to the worker" ({ k: "req", req }); packages/engine/README.md, "Messages" (t and its fields).
    protocol: {
      decoder: () => (message: any): Request[] => {
        if (message?.k !== "req" || !message.req) return [];
        const r = message.req;
        return [
          {
            kind: r.t,
            doc: r.docId,
            version: r.version,
            text: r.text,
            target: r.target,
            guess: r.t === "guess" ? r.on : r.guess,
            viewport: typeof r.vpFrom === "number" && typeof r.vpTo === "number" ? [r.vpFrom, r.vpTo] : undefined,
            applyTo: Array.isArray(r.changes) ? (text: string) => applySplices(text, r.changes) : undefined,
          },
        ];
      },
      // packages/engine/README.md, "A batch in detail": Uint32Array pairs, prefix and endStates; line 0 enters state 0, the initial state.
      batch: (doc, version, lineCount, { statesOnly }) => ({
        t: "batch",
        docId: doc,
        version,
        kind: "visible",
        firstLine: 0,
        lineCount,
        pairs: new Uint32Array(0),
        prefix: new Uint32Array(lineCount + 1),
        layout: "pairs",
        startState: 0,
        endStates: new Uint32Array(lineCount),
        exact: true,
        statesOnly,
        exactTo: lineCount,
        lineTotal: lineCount,
      }),
      settled: (doc, version, lineCount) => ({ t: "settled", docId: doc, version, lineTotal: lineCount }),
    },

    // packages/loader/README.md, "The paint cache": store paint, a record's text is the whole document.
    cacheEntryText: (write) => (write.store === "paint" && typeof (write.value as any)?.text === "string" ? (write.value as any).text : null),

    staticBlockContract: checkStaticBlock,
  };
}
