// Unit checks of the static command (tools/highlightStatic.ts), run as a host runs it: one process, one JSON line
// in and one out per request. Every answer reads back into its request's text exactly, with the prerender's spans
// for that text and its plain roles; a "\r\n" line break keeps its "\r" and the colours of "\n"; U+2028 and U+2029
// neither end a request nor appear raw in an answer. A bad request gets
// an error and the process keeps serving; stdin closing ends it; an asset it does not have stops it before any request.
//   bun test/highlightStatic.ts
import { spawn } from "node:child_process";
import { createPrerenderer } from "../build/index";
import { readStaticBlock } from "../src/staticBlock";
import { onLines } from "../tools/jsonLines";
import { LOADER, NODE_MODULES, SCRATCH } from "../tools/paths";
import { loadTree } from "../../../tools/shared/corpus.ts";
import { LUWU_CORPUS } from "../../../tools/shared/paths.ts";

const failures: string[] = [];
const check = (cond: unknown, what: string) => { if (!cond) failures.push(what); };
const ASSET = "luwu-0cee75a";
const TARGETS = ["luwu", "luau"];
/** What luwu.org asks for: operators, names and punctuation in the text colour. */
const PLAIN = [5, 9, 10];

interface Session {
  ask(line: string): Promise<string>;
  /** Closes stdin and waits for the process to end. */
  close(deadlineMs: number): Promise<{ code: number | null; stderr: string }>;
}

function start(args: readonly string[]): Session {
  const child = spawn(process.execPath, ["tools/highlightStatic.ts", ...args], { cwd: LOADER, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (part: string) => { stderr += part; });
  // A process that died is a failed check below, not this test's crash.
  child.stdin.on("error", () => {});
  const exited = new Promise<number | null>(done => child.on("exit", code => done(code)));
  // Answers are read as a host reads them, a line ending at "\n" alone.
  const answers: string[] = [];
  let ended = false;
  let wake = (): void => {};
  onLines(child.stdout, line => { answers.push(line); wake(); }, () => { ended = true; wake(); });
  return {
    async ask(line) {
      child.stdin.write(`${line}\n`);
      while (answers.length === 0 && !ended) await new Promise<void>(done => { wake = done; });
      return answers.shift() ?? `(the process ended: ${stderr.trim()})`;
    },
    async close(deadlineMs) {
      child.stdin.end();
      const timer = new Promise<"deadline">(done => setTimeout(() => done("deadline"), deadlineMs).unref());
      const code = await Promise.race([exited, timer]);
      if (code === "deadline") { child.kill(); return { code: null, stderr: `still running after ${deadlineMs} ms` }; }
      return { code, stderr };
    },
  };
}

const parsed = (line: string): Record<string, unknown> => { try { return JSON.parse(line); } catch { return { unparsed: line }; } };
const spansOf = (html: string) => JSON.stringify(readStaticBlock(html)?.lines.map(l => [...l]) ?? null);

const oracle = await createPrerenderer({ asset: ASSET, dependencyRoot: NODE_MODULES, scratchDir: `${SCRATCH}/loader/static-test` });
check(JSON.stringify(oracle.targets) === JSON.stringify(TARGETS), `the asset's targets: ${oracle.targets.join(", ")}`);

// 1. Every answer: one JSON line whose html reads back into the request's text, with the prerender's spans, both
// with every role and with the plain roles bare.
const EDGES = [
  "", "\n", "  \n\t\n", "a & b < c > d \"q\" 'q'", "local s = \"héllo \u{1F431}\" -- é",
  "--[[ open\nstill a comment\n]] local x = `a{ {b = 1} }c`", "print(1)\n", "local x = 1\r\nlocal y = [[\r\nlong\r\n]]\r\n",
  "type T = { a: number }\r\nlocal t: T = { a = 1 }\nreturn t",
  // JSON leaves these raw in a string, and node:readline ends a line at the first two.
  "local s = \"a\u2028b\u2029c\u0085d\" -- \u2028\nprint(s)",
];
const texts = [...EDGES, ...loadTree(LUWU_CORPUS).map(f => f.text)];
const session = start(["--asset", ASSET]);
let answered = 0;
let plainSpans = 0;
for (const target of TARGETS) {
  for (const plainRoles of [undefined, PLAIN]) {
    for (const [i, text] of texts.entries()) {
      const what = `${target}${plainRoles ? " plain" : ""} text ${i}`;
      const line = await session.ask(JSON.stringify({ target, text, plainRoles }));
      check(!/[\u2028\u2029]/.test(line), `${what}: the answer holds a raw U+2028 or U+2029, where a reader may end its line`);
      const reply = parsed(line);
      const html = reply["html"];
      if (typeof html !== "string") { check(false, `${what}: no html: ${JSON.stringify(reply).slice(0, 200)}`); continue; }
      answered++;
      check(readStaticBlock(html)?.text === text, `${what}: the html does not read back into the request's text`);
      const want = oracle.prerender(text.replaceAll("\r\n", "\n"), plainRoles ? { target, plainRoles } : { target }).html;
      check(text.includes("\r") ? spansOf(html) === spansOf(want) : html === want, `${what}: not the prerender's markup`);
      if (plainRoles) plainSpans += PLAIN.reduce((n, role) => n + html.split(`class="r${role}"`).length - 1, 0);
    }
  }
}
check(answered === 2 * TARGETS.length * texts.length, `answered ${answered} of ${2 * TARGETS.length * texts.length}`);
check(plainSpans === 0, `${plainSpans} spans of plain roles`);
check(/class="r10"/.test(parsed(await session.ask(JSON.stringify({ target: "luwu", text: "f(x)" })))["html"] as string), "f(x) without plain roles has no punctuation span");

// 2. A bad request gets an error naming what was wrong, and the next request is answered as before.
const BAD: [string, RegExp][] = [
  ["not json", /^HL_STATIC_REQUEST: not JSON/],
  ["null", /^HL_STATIC_REQUEST: a request is/],
  ["[1]", /^HL_STATIC_REQUEST: a request is/],
  [JSON.stringify({ text: "x" }), /^HL_STATIC_REQUEST: a request is/],
  [JSON.stringify({ target: "luwu", text: 5 }), /^HL_STATIC_REQUEST: a request is/],
  [JSON.stringify({ target: "lua", text: "x" }), /^HL_NO_TARGET: no grammar for lua; use luwu or luau$/],
  [JSON.stringify({ target: "luwu", text: "a\rb" }), /^HL_STATIC_CR: /],
  [JSON.stringify({ target: "luwu", text: "a\r" }), /^HL_STATIC_CR: /],
  [JSON.stringify({ target: "luwu", text: "a\r\r\nb" }), /^HL_STATIC_CR: /],
  [JSON.stringify({ target: "luwu", text: "x", plainRoles: [11] }), /^HL_STATIC_REQUEST: plainRoles is a list of roles, whole numbers 0 to 10$/],
  [JSON.stringify({ target: "luwu", text: "x", plainRoles: [1.5] }), /^HL_STATIC_REQUEST: plainRoles is/],
  [JSON.stringify({ target: "luwu", text: "x", plainRoles: [-1] }), /^HL_STATIC_REQUEST: plainRoles is/],
  [JSON.stringify({ target: "luwu", text: "x", plainRoles: "5" }), /^HL_STATIC_REQUEST: plainRoles is/],
  [JSON.stringify({ target: "luwu", text: "x", plainRole: [5] }), /^HL_STATIC_REQUEST: unknown field plainRole; a request has target, text, plainRoles$/],
];
const good = JSON.stringify({ target: "luau", text: "local n = 1" });
const goodHtml = oracle.prerender("local n = 1", { target: "luau" }).html;
for (const [line, error] of BAD) {
  const reply = parsed(await session.ask(line));
  check(Object.keys(reply).join() === "error" && error.test(String(reply["error"])), `${line}: ${JSON.stringify(reply)}`);
  check(parsed(await session.ask(good))["html"] === goodHtml, `after ${line}, the next request was not answered`);
}

// 3. stdin closing ends the process, cleanly.
const ended = await session.close(10_000);
check(ended.code === 0 && ended.stderr === "", `after stdin closed: exit ${ended.code}, ${ended.stderr.trim()}`);

// 4. An asset it does not have, or another argument, stops it before any request, naming what it has.
const missing = await start(["--asset", "nope"]).close(30_000);
check(missing.code !== 0 && /HL_TARGET: unknown target nope; use luwu or luau or /.test(missing.stderr), `an unknown asset: exit ${missing.code}, ${missing.stderr.trim().slice(0, 300)}`);
const usage = await start(["--target", "luwu"]).close(30_000);
check(usage.code === 64 && usage.stderr.includes("HL_STATIC_USAGE"), `another argument: exit ${usage.code}, ${usage.stderr.trim()}`);

console.log(`static command: ${answered} answers over ${texts.length} texts, ${TARGETS.length} targets and 2 role sets, ${BAD.length} bad requests`);
if (failures.length > 0) {
  console.error(`FAIL ${failures.length}\n${failures.slice(0, 30).join("\n")}`);
  process.exit(1);
}
console.log("ok");
