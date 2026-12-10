import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { Gap, type Driver, type Need } from "./port.ts";

export const ROOT = resolve(import.meta.dirname, "../../../..");

export class Pending extends Error {}
export class NotRun extends Error {}
export class Failure extends Error {}

export interface Line {
  item: string;
  words: string;
  needs?: Need[];
  dom?: boolean;
  notRun?: string;
  timeoutMs?: number;
  run(driver: Driver, ctx: Ctx): Promise<void>;
}

export interface Ctx {
  tmp(name: string): string;
  once<T>(key: string, make: () => Promise<T>): Promise<T>;
  note(text: string): void;
  readonly dom: boolean;
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Failure(message);
}

export function same(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Failure(`${message}: got ${a}, expected ${e}`);
}

export function hasDom(): boolean {
  return typeof (globalThis as any).document?.createElement === "function";
}

export function scratchBase(): string {
  return process.env.LUWU_HL_SCRATCH ?? tmpdir();
}

export function makeTmp(prefix: string): string {
  return mkdtempSync(join(scratchBase(), `luwu-hl-acceptance-${prefix}-`));
}

export function removeTree(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 3 });
}

// Release packages resolve from the root because the loader's tsconfig maps vscode-textmate to the fork.
export const rootRequire = createRequire(join(ROOT, "package.json"));

export function runProcess(command: string, args: string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number }): Promise<{ exitCode: number; output: string }> {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill(), options.timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ exitCode: code ?? -1, output });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ exitCode: -1, output: output + String(error) });
    });
  });
}

export function snapshotTree(root: string, skip: (relative: string) => boolean): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string, relative: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (skip(rel)) continue;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        files.set(rel, "link");
      } else if (entry.isDirectory()) {
        files.set(`${rel}/`, "dir");
        walk(full, rel);
      } else {
        const stat = lstatSync(full);
        files.set(rel, `${stat.size}:${stat.mtimeMs}`);
      }
    }
  };
  walk(root, "");
  return files;
}

export function diffTrees(before: Map<string, string>, after: Map<string, string>): string[] {
  const changes: string[] = [];
  for (const [path, value] of after) {
    const old = before.get(path);
    if (old === undefined) changes.push(`added ${path}`);
    else if (old !== value && value !== "dir") changes.push(`changed ${path}`);
  }
  for (const path of before.keys()) if (!after.has(path)) changes.push(`removed ${path}`);
  return changes;
}

export const skipGitAndDependencyRoot = (relative: string) => relative === ".git" || relative === "node_modules";

export function gitBlobSha1(path: string): { sha1: string; bytes: number } {
  const text = readFileSync(path).toString("latin1").replace(/\r\n/g, "\n");
  const bytes = Buffer.from(text, "latin1");
  const sha1 = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  return { sha1, bytes: bytes.length };
}

export class FakeWorker {
  posted: unknown[] = [];
  onmessage: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  onmessageerror: ((event: any) => void) | null = null;
  terminated = false;
  readonly #listeners = new Map<string, Set<(event: any) => void>>();

  constructor(readonly url?: string, readonly options?: unknown) {}

  postMessage(message: unknown, _transfer?: unknown): void {
    let copy = message;
    try {
      copy = structuredClone(message);
    } catch {}
    this.posted.push(copy);
  }
  addEventListener(type: string, listener: (event: any) => void): void {
    let set = this.#listeners.get(type);
    if (!set) this.#listeners.set(type, (set = new Set()));
    set.add(listener);
  }
  removeEventListener(type: string, listener: (event: any) => void): void {
    this.#listeners.get(type)?.delete(listener);
  }
  terminate(): void {
    this.terminated = true;
  }
  #emit(type: string, event: any): void {
    const handler = type === "message" ? this.onmessage : type === "error" ? this.onerror : null;
    handler?.call(this, event);
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener.call(this, event);
  }
  deliver(data: unknown): void {
    this.#emit("message", { type: "message", data, target: this, currentTarget: this });
  }
  fail(message: string): void {
    this.#emit("error", { type: "error", message, error: new Error(message), target: this, preventDefault() {} });
  }
}

// Arrow members, so the page may call the clock detached.
export class FakeClock {
  #now = 0;
  #sequence = 0;
  readonly #timers = new Map<number, { at: number; run: () => void }>();
  armed: number[] = [];

  now = (): number => this.#now;
  setTimeout = (run: () => void, milliseconds: number): unknown => {
    const id = ++this.#sequence;
    this.#timers.set(id, { at: this.#now + Math.max(0, milliseconds || 0), run });
    this.armed.push(milliseconds);
    return id;
  };
  clearTimeout = (handle: unknown): void => {
    this.#timers.delete(handle as number);
  };
  advance(milliseconds: number): void {
    const end = this.#now + milliseconds;
    for (;;) {
      let next: [number, { at: number; run: () => void }] | undefined;
      for (const entry of this.#timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      this.#timers.delete(next[0]);
      this.#now = next[1].at;
      next[1].run();
    }
    this.#now = end;
  }
}

export interface IdbRecord {
  opens: { name: string; version?: number }[];
  deletes: string[];
  puts: { store: string; key: unknown; value: unknown }[];
  touched: boolean;
}

export function fakeIndexedDb(record: IdbRecord, schedule: (run: () => void) => void): unknown {
  const request = (result: unknown) => {
    const req: any = { result, error: null, readyState: "pending", onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null, listeners: new Map<string, Set<(e: any) => void>>() };
    req.addEventListener = (type: string, fn: (e: any) => void) => (req.listeners.get(type) ?? req.listeners.set(type, new Set()).get(type)).add(fn);
    req.removeEventListener = (type: string, fn: (e: any) => void) => req.listeners.get(type)?.delete(fn);
    req.fire = (type: string) => {
      const event = { type, target: req, currentTarget: req, oldVersion: 0, newVersion: 1 };
      req[`on${type}`]?.call(req, event);
      for (const fn of [...(req.listeners.get(type) ?? [])]) fn.call(req, event);
    };
    return req;
  };
  const store = (name: string) => ({
    name,
    put(value: unknown, key?: unknown) {
      record.puts.push({ store: name, key: key ?? (value as any)?.key, value });
      const req = request(key);
      schedule(() => req.fire("success"));
      return req;
    },
    add(value: unknown, key?: unknown) {
      return this.put(value, key);
    },
    get(_key: unknown) {
      const req = request(undefined);
      schedule(() => req.fire("success"));
      return req;
    },
    getAll() {
      const req = request([]);
      schedule(() => req.fire("success"));
      return req;
    },
    delete() {
      const req = request(undefined);
      schedule(() => req.fire("success"));
      return req;
    },
    clear() {
      const req = request(undefined);
      schedule(() => req.fire("success"));
      return req;
    },
    count() {
      const req = request(0);
      schedule(() => req.fire("success"));
      return req;
    },
    openCursor() {
      const req = request(null);
      schedule(() => req.fire("success"));
      return req;
    },
    createIndex() {
      return {};
    },
    index() {
      return this;
    },
  });
  const db: any = {
    objectStoreNames: { contains: () => true, length: 1, item: () => "cache" },
    createObjectStore: (name: string) => store(name),
    deleteObjectStore() {},
    transaction(names: string | string[]) {
      const tx: any = { oncomplete: null, onerror: null, onabort: null, error: null, objectStore: (name: string) => store(name ?? String(names)), commit() {}, abort() {}, addEventListener(type: string, fn: () => void) { if (type === "complete") schedule(fn); } };
      schedule(() => tx.oncomplete?.({ type: "complete", target: tx }));
      return tx;
    },
    close() {},
    addEventListener() {},
    onversionchange: null,
  };
  return {
    open(name: string, version?: number) {
      record.touched = true;
      record.opens.push({ name, ...(version === undefined ? {} : { version }) });
      const req = request(db);
      schedule(() => {
        req.readyState = "done";
        req.fire("upgradeneeded");
        req.fire("success");
      });
      return req;
    },
    deleteDatabase(name: string) {
      record.touched = true;
      record.deletes.push(name);
      const req = request(undefined);
      schedule(() => req.fire("success"));
      return req;
    },
    databases: async () => [],
    cmp: (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0),
  };
}

export interface HeadObservation {
  workers: { url: string; options: unknown }[];
  fetches: string[];
  preloads: string[];
  idb: IdbRecord;
  idbRead: boolean;
  errors: string[];
}

// Runs a classic inline script against recording stand-ins for the browser globals it reaches.
export async function runHeadScript(source: string, options: { pageUrl: string; files?: { publicPath: string; outDir: string } }): Promise<HeadObservation> {
  const seen: HeadObservation = { workers: [], fetches: [], preloads: [], idb: { opens: [], deletes: [], puts: [], touched: false }, idbRead: false, errors: [] };
  const queue: (() => void)[] = [];
  const schedule = (run: () => void) => queue.push(run);
  const page = new URL(options.pageUrl);
  const absolute = (value: unknown) => {
    try {
      return new URL(String((value as any)?.url ?? value), page).href;
    } catch {
      return String(value);
    }
  };
  const fileFor = (href: string) => {
    if (!options.files) return null;
    const url = new URL(href);
    if (url.origin !== page.origin || !url.pathname.startsWith(options.files.publicPath)) return null;
    const path = join(options.files.outDir, decodeURIComponent(url.pathname.slice(options.files.publicPath.length)));
    return existsSync(path) && lstatSync(path).isFile() ? path : null;
  };
  const element = (tag: string): any => {
    const attrs: Record<string, string> = {};
    return {
      tagName: tag.toUpperCase(),
      attrs,
      dataset: {},
      style: {},
      setAttribute(name: string, value: string) {
        attrs[name] = String(value);
        (this as any)[name] = String(value);
      },
      getAttribute: (name: string) => attrs[name] ?? null,
      appendChild(child: unknown) {
        return child;
      },
      append() {},
      addEventListener() {},
      remove() {},
    };
  };
  const adopt = (child: any) => {
    const rel = child?.rel ?? child?.attrs?.rel;
    const href = child?.href ?? child?.attrs?.href;
    if (rel && href) seen.preloads.push(absolute(href));
    const src = child?.src ?? child?.attrs?.src;
    if (src) seen.preloads.push(absolute(src));
    return child;
  };
  const doc: any = {
    baseURI: page.href,
    URL: page.href,
    readyState: "loading",
    currentScript: element("script"),
    documentElement: { ...element("html"), classList: { add() {}, remove() {}, contains: () => false } },
    head: { ...element("head"), appendChild: adopt, append: (...children: unknown[]) => children.forEach(adopt), insertBefore: adopt, prepend: (...children: unknown[]) => children.forEach(adopt) },
    body: { ...element("body"), appendChild: adopt, append: (...children: unknown[]) => children.forEach(adopt) },
    createElement: element,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    visibilityState: "visible",
    hidden: false,
  };
  const idb = fakeIndexedDb(seen.idb, schedule);
  class RecordingWorker extends FakeWorker {
    constructor(url: unknown, workerOptions?: unknown) {
      super(absolute(url), workerOptions);
      seen.workers.push({ url: absolute(url), options: workerOptions });
    }
  }
  const fetchStub = async (input: unknown) => {
    const href = absolute(input);
    seen.fetches.push(href);
    const path = fileFor(href);
    return path ? new Response(readFileSync(path)) : new Response("missing", { status: 404 });
  };
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const sandbox: any = {
    document: doc,
    location: { href: page.href, origin: page.origin, protocol: page.protocol, host: page.host, hostname: page.hostname, pathname: page.pathname, search: page.search, hash: page.hash },
    navigator: { hardwareConcurrency: 4, userAgent: "luwu-hl-acceptance", language: "en", deviceMemory: 8 },
    Worker: RecordingWorker,
    fetch: fetchStub,
    crossOriginIsolated: true,
    setTimeout: (run: () => void) => {
      const id = ++timerId;
      timers.set(id, run);
      schedule(() => {
        const t = timers.get(id);
        timers.delete(id);
        t?.();
      });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
    requestIdleCallback: (run: (deadline: unknown) => void) => {
      schedule(() => run({ didTimeout: false, timeRemaining: () => 50 }));
      return 0;
    },
    cancelIdleCallback() {},
    requestAnimationFrame: (run: (time: number) => void) => {
      schedule(() => run(0));
      return 0;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  Object.defineProperty(sandbox, "indexedDB", {
    get() {
      seen.idbRead = true;
      return idb;
    },
  });
  const unknown = (name: string): any =>
    new Proxy(function () {}, {
      get: (_t, key) => (key === Symbol.toPrimitive ? () => "" : key === "then" ? undefined : unknown(`${name}.${String(key)}`)),
      apply: () => unknown(`${name}()`),
      construct: () => unknown(`new ${name}`),
    });
  const scope: any = new Proxy(sandbox, {
    has: () => true,
    get(target, key) {
      if (key === Symbol.unscopables) return undefined;
      if (key === "window" || key === "self" || key === "globalThis" || key === "top" || key === "parent") return scope;
      if (key in target) return target[key];
      if (typeof key === "string" && key in globalThis) return (globalThis as any)[key];
      return typeof key === "string" ? unknown(key) : undefined;
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
  try {
    new Function("scope", `with (scope) {\n${source}\n}`).call(scope, scope);
  } catch (error) {
    seen.errors.push(String(error));
  }
  for (let round = 0; round < 200; round++) {
    await new Promise((done) => setTimeout(done, 0));
    if (queue.length === 0) {
      await new Promise((done) => setTimeout(done, 5));
      if (queue.length === 0) break;
    }
    for (const run of queue.splice(0)) {
      try {
        run();
      } catch (error) {
        seen.errors.push(String(error));
      }
    }
  }
  return seen;
}

export type Node = { type: "el"; tag: string; attrs: Record<string, string>; children: Node[] } | { type: "text"; text: string };

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW = new Set(["script", "style"]);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === "#") return String.fromCodePoint(body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10));
    return NAMED[body] ?? whole;
  });
}

export function parseHtml(html: string): Node {
  const rootNode: Node = { type: "el", tag: "#root", attrs: {}, children: [] };
  const stack: Extract<Node, { type: "el" }>[] = [rootNode as Extract<Node, { type: "el" }>];
  const tagPattern = /<!--[\s\S]*?-->|<![^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g;
  let at = 0;
  const text = (value: string) => {
    if (value) stack[stack.length - 1]!.children.push({ type: "text", text: decodeEntities(value) });
  };
  for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
    text(html.slice(at, match.index));
    at = tagPattern.lastIndex;
    if (match[1]) {
      const tag = match[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tag === tag) {
          stack.length = i;
          break;
        }
      }
    } else if (match[2]) {
      const tag = match[2].toLowerCase();
      const attrs: Record<string, string> = {};
      for (const a of (match[3] ?? "").matchAll(/([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[a[1]!.toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
      const node: Extract<Node, { type: "el" }> = { type: "el", tag, attrs, children: [] };
      stack[stack.length - 1]!.children.push(node);
      if (RAW.has(tag)) {
        const end = html.toLowerCase().indexOf(`</${tag}`, at);
        const stop = end < 0 ? html.length : end;
        node.children.push({ type: "text", text: html.slice(at, stop) });
        const close = html.indexOf(">", stop);
        at = end < 0 ? html.length : close + 1;
        tagPattern.lastIndex = at;
      } else if (!VOID.has(tag) && !match[4]) {
        stack.push(node);
      }
    }
  }
  text(html.slice(at));
  return rootNode;
}

export function textOf(node: Node): string {
  return node.type === "text" ? node.text : node.children.map(textOf).join("");
}

export function findAll(node: Node, test: (el: Extract<Node, { type: "el" }>) => boolean, out: Extract<Node, { type: "el" }>[] = []): Extract<Node, { type: "el" }>[] {
  if (node.type === "el") {
    if (test(node)) out.push(node);
    for (const child of node.children) findAll(child, test, out);
  }
  return out;
}

// Each character of the text with the elements around it, outermost first.
export function charsWithAncestors(node: Node, ancestors: Extract<Node, { type: "el" }>[] = [], out: { ch: string; ancestors: Extract<Node, { type: "el" }>[] }[] = []) {
  if (node.type === "text") for (const ch of node.text) out.push({ ch, ancestors });
  else for (const child of node.children) charsWithAncestors(child, node.tag === "#root" ? ancestors : [...ancestors, node], out);
  return out;
}

export function classesOf(el: { attrs: Record<string, string> }): string[] {
  return (el.attrs.class ?? "").split(/\s+/).filter(Boolean);
}

export function parseHeaderRules(text: string): { pattern: string; headers: Record<string, string> }[] {
  const rules: { pattern: string; headers: Record<string, string> }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) rules.push({ pattern: raw.trim(), headers: {} });
    else {
      const rule = rules[rules.length - 1];
      const colon = raw.indexOf(":");
      if (rule && colon > 0) rule.headers[raw.slice(0, colon).trim().toLowerCase()] = raw.slice(colon + 1).trim();
    }
  }
  return rules;
}

export function headerPatternMatches(pattern: string, url: URL): boolean {
  const target = /^https?:\/\//.test(pattern) ? url.href.replace(/[?#].*$/, "") : url.pathname;
  const source = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/:[a-zA-Z]\w*/g, "[^/]+");
  return new RegExp(`^${source}$`).test(target);
}

let tokenizerPromise: Promise<any> | null = null;

export interface CommentFact {
  inside: boolean; // within a comment's extent: a line comment to its line's end, a block comment between its delimiters
  inBlock: boolean;
  embedded: boolean; // fenced code in a block comment
  bare: boolean; // no scope but the grammar's own
}

// What the release vscode-textmate on Oniguruma says of each character, line by line.
export async function commentFacts(text: string, grammars: { luwu: string; luau: string }): Promise<CommentFact[][]> {
  tokenizerPromise ??= (async () => {
    const vsctm = rootRequire(rootRequire.resolve("vscode-textmate"));
    const onig = rootRequire(rootRequire.resolve("vscode-oniguruma"));
    const wasm = readFileSync(rootRequire.resolve("vscode-oniguruma/release/onig.wasm"));
    await onig.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
    const registry = new vsctm.Registry({
      onigLib: Promise.resolve({ createOnigScanner: (p: string[]) => new onig.OnigScanner(p), createOnigString: (s: string) => new onig.OnigString(s) }),
      loadGrammar: async (scope: string) => {
        const path = scope === "source.luwu" ? grammars.luwu : scope === "source.luau" ? grammars.luau : null;
        return path ? vsctm.parseRawGrammar(readFileSync(path, "utf8"), path) : null;
      },
    });
    return { grammar: await registry.loadGrammar("source.luwu"), INITIAL: vsctm.INITIAL };
  })();
  const { grammar, INITIAL } = await tokenizerPromise;
  let state = INITIAL;
  let inBlock = false;
  return text.split("\n").map((line) => {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    const facts: CommentFact[] = [];
    let lineComment = false;
    for (const token of result.tokens) {
      const end = Math.min(token.endIndex, line.length);
      const piece = line.slice(token.startIndex, end);
      const scopes: string[] = token.scopes;
      const blockDelimiter = scopes.some((s) => s.startsWith("comment.block"));
      const opens = blockDelimiter && !inBlock && /^--\[=*\[/.test(piece);
      if (opens) inBlock = true;
      if (!inBlock && scopes.some((s) => s.startsWith("comment.line"))) lineComment = true;
      const embedded = inBlock && scopes.some((s) => s.startsWith("meta.embedded"));
      for (let i = token.startIndex; i < end; i++) facts.push({ inside: inBlock || lineComment, inBlock, embedded, bare: scopes.length === 1 });
      if (inBlock && !opens && blockDelimiter && /\]=*\]$/.test(piece)) inBlock = false;
    }
    return facts;
  });
}

export async function loadCm() {
  return { state: await import("@codemirror/state"), view: await import("@codemirror/view") };
}

export async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((done) => setTimeout(done, 16));
}

export async function mountView(doc: string, extensions: unknown[]) {
  const { state, view } = await loadCm();
  const parent = (globalThis as any).document.createElement("div");
  (globalThis as any).document.body.appendChild(parent);
  const editor = new view.EditorView({ state: state.EditorState.create({ doc, extensions: extensions as any }), parent });
  let live = true;
  return {
    view: editor,
    parent,
    destroy() {
      if (!live) return;
      live = false;
      editor.destroy();
      parent.remove();
    },
  };
}

export function readJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function isUnbound(driver: Driver, need: Need): string | null {
  const value = driver[need] as unknown;
  return value instanceof Gap ? value.text : null;
}
