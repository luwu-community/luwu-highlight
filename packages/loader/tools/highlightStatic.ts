// Static blocks for a host's build that colours many texts, such as a documentation site: one process loads the
// grammar once and answers one JSON line per request on stdin, in order, until stdin closes.
//   bun tools/highlightStatic.ts [--asset name]
// A request is {"target": "luwu", "text": "...", "plainRoles": [5, 10]}, target being one of the asset's view targets
// and plainRoles, optional, the roles the page draws as plain text (bare text in the markup). Its answer is an object,
// so later fields can join it: {"html": "..."}, the static block's inner markup (src/staticBlock.ts), whose text is
// the request's text exactly, or {"error": "..."} for that request alone. --asset names the asset G (default: the
// provider's default); an asset it does not have stops the process before any request. A line ends at "\n" alone
// (tools/jsonLines.ts). LUWU_HL_NODE_MODULES and LUWU_HL_SCRATCH apply as in the other tools.
import { ROLE_NAMES } from "../../textmate/src/roles.ts";
import { createPrerenderer, type Prerenderer, type PrerenderOptions } from "../build/index";
import { jsonLine, onLines } from "./jsonLines";
import { NODE_MODULES, SCRATCH } from "./paths";

const args = process.argv.slice(2);
const asset = args[0] === "--asset" ? args[1] : undefined;
if (args.length > 0 && (args.length !== 2 || asset === undefined)) {
  console.error(`HL_STATIC_USAGE: bun tools/highlightStatic.ts [--asset name], not ${args.join(" ")}`);
  process.exit(64);
}

/**
 * The inner markup of `text`, line breaks kept as sent. The prerender reads "\r\n" as "\n", so a line that ended in
 * "\r\n" gets its "\r" back after its last span: its colours are those of the same text with "\n".
 */
function staticInner(prerenderer: Prerenderer, text: string, options: PrerenderOptions): string {
  if (!text.includes("\r")) return prerenderer.prerender(text, options).html;
  const lines = text.split("\n");
  if (lines.some((line, i) => line.indexOf("\r") !== (i < lines.length - 1 && line.endsWith("\r") ? line.length - 1 : -1))) {
    throw new Error("HL_STATIC_CR: a \"\\r\" that does not end a line; send line breaks as \"\\n\" or \"\\r\\n\"");
  }
  const html = prerenderer.prerender(text, options).html.split("\n");
  return html.map((line, i) => (lines[i]!.endsWith("\r") ? `${line}\r` : line)).join("\n");
}

const REQUEST_FIELDS = new Set(["target", "text", "plainRoles"]);
const isRole = (role: unknown): role is number => Number.isInteger(role) && (role as number) >= 0 && (role as number) < ROLE_NAMES.length;

function answer(prerenderer: Prerenderer, line: string): { html: string } | { error: string } {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch (e) {
    return { error: `HL_STATIC_REQUEST: not JSON: ${(e as Error).message}` };
  }
  const fields = (typeof request === "object" && request !== null && !Array.isArray(request) ? request : {}) as Record<string, unknown>;
  const { target, text, plainRoles } = fields;
  if (typeof target !== "string" || typeof text !== "string") {
    return { error: "HL_STATIC_REQUEST: a request is {\"target\": string, \"text\": string, \"plainRoles\"?: [role]}" };
  }
  const unknown = Object.keys(fields).find(key => !REQUEST_FIELDS.has(key));
  if (unknown !== undefined) return { error: `HL_STATIC_REQUEST: unknown field ${unknown}; a request has ${[...REQUEST_FIELDS].join(", ")}` };
  if (plainRoles !== undefined && !(Array.isArray(plainRoles) && plainRoles.every(isRole))) {
    return { error: `HL_STATIC_REQUEST: plainRoles is a list of roles, whole numbers 0 to ${ROLE_NAMES.length - 1}` };
  }
  try {
    return { html: staticInner(prerenderer, text, plainRoles === undefined ? { target } : { target, plainRoles }) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

const prerenderer = await createPrerenderer({ asset, dependencyRoot: NODE_MODULES, scratchDir: `${SCRATCH}/loader/static` });
onLines(process.stdin, line => process.stdout.write(jsonLine(answer(prerenderer, line))));
