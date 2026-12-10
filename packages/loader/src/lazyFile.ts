// The lazy file: the assets G whose targets the first worker adds on first need, in one request. It is one JSON array,
// so a host compresses it as JSON: the pins on the first line, then each asset's exact bytes after a comma. A pin
// names its asset's byte length, so a reader slices the bytes it hashes without parsing them.
import type { AssetPin } from "@luwu/highlight-provider/artifact";
import { digestHex } from "./core/digest";

/** One asset of the file, with the pin its own checks read it by. */
export interface LazyEntry {
  readonly pin: AssetPin;
  readonly bytes: Uint8Array;
}

const NEWLINE = 10, COMMA = 44, CLOSE = 93;
const fail = (what: string): never => { throw new Error(`HL_LAZY_FORMAT ${what}`); };

/** `[` + the pins + `\n` + `,` asset ... + `]`. */
export function writeLazyFile(entries: readonly LazyEntry[]): Uint8Array {
  const head = new TextEncoder().encode(`[${JSON.stringify(entries.map(e => e.pin))}\n`);
  const out = new Uint8Array(head.length + entries.reduce((n, e) => n + 1 + e.bytes.length, 0) + 1);
  out.set(head);
  let at = head.length;
  for (const e of entries) {
    out[at++] = COMMA;
    out.set(e.bytes, at);
    at += e.bytes.length;
  }
  out[at] = CLOSE;
  return out;
}

/** The file's assets in order, once its SHA-256 is the one the build gave; each asset is still read by its own pin after. */
export async function readLazyFile(bytes: Uint8Array, sha256: string): Promise<LazyEntry[]> {
  if (await digestHex(bytes) !== sha256) throw new Error("HL_LAZY_HASH");
  const line = bytes.indexOf(NEWLINE);
  if (line < 0) fail("no pins");
  const pins = JSON.parse(new TextDecoder().decode(bytes.subarray(1, line))) as AssetPin[];
  let at = line + 1;
  const entries = pins.map(pin => {
    if (bytes[at] !== COMMA || at + 1 + pin.byteLength >= bytes.length) fail("an asset is cut short");
    const slice = bytes.subarray(at + 1, at + 1 + pin.byteLength);
    at += 1 + pin.byteLength;
    return { pin, bytes: slice };
  });
  if (at !== bytes.length - 1 || bytes[at] !== CLOSE) fail("bytes after the last asset");
  return entries;
}
