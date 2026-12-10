// The static command's lines (tools/highlightStatic.ts), for the command and its test: a line ends at "\n" alone,
// never at the U+2028 and U+2029 that node:readline also ends lines at and that JSON leaves raw inside a string.
import type { Readable } from "node:stream";

/** Calls `each` with every line of `stream` read as UTF-8, the last one even without its "\n", then `end`. */
export function onLines(stream: Readable, each: (line: string) => void, end?: () => void): void {
  const decoder = new TextDecoder();
  let pending = "";
  const cut = (text: string): void => {
    pending += text;
    let start = 0;
    for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n", start)) {
      each(pending.slice(start, at));
      start = at + 1;
    }
    pending = pending.slice(start);
  };
  stream.on("data", (chunk: Uint8Array) => cut(decoder.decode(chunk, { stream: true })));
  stream.on("end", () => {
    cut(decoder.decode());
    if (pending !== "") each(pending);
    end?.();
  });
}

/** `value` as one JSON line, U+2028 and U+2029 escaped so that no reader ends the line there. */
export const jsonLine = (value: unknown): string =>
  `${JSON.stringify(value).replace(/[\u2028\u2029]/g, (separator) => (separator === "\u2028" ? "\\u2028" : "\\u2029"))}\n`;
