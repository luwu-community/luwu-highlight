// Paint seeds: exact colours known before the engine is ready, from the build
// (pre-highlighted default buffer) or from IndexedDB (persisted cache). Both use
// C2 packed lines and the same identity gate, and both are dropped per line on
// that line's first edit and replaced wholesale by engine batches.

export interface SeedData {
  /** Provider identity + vscode-textmate build + classifier version + style map hash. */
  readonly identity: string;
  readonly lineCount: number;
  readonly prefix: ArrayLike<number>;
  readonly pairs: ArrayLike<number>;
}

/** A prerender of one text for one target; its identity is the build's and the target's (seedIdentity). */
export interface PrerenderSeed extends SeedData { readonly text: string }

/** Splits a C2 batch into per-line views. */
export function seedLines(seed: SeedData): Uint32Array[] {
  const pairs = seed.pairs instanceof Uint32Array ? seed.pairs : Uint32Array.from(seed.pairs);
  const out: Uint32Array[] = new Array(seed.lineCount);
  for (let i = 0; i < seed.lineCount; i++) out[i] = pairs.subarray(seed.prefix[i]!, seed.prefix[i + 1]!);
  return out;
}

/** Joins per-line spans into one C2 batch. */
export function joinLines(lines: readonly (Uint32Array | null)[]): { prefix: Uint32Array; pairs: Uint32Array } {
  const prefix = new Uint32Array(lines.length + 1);
  let size = 0;
  for (let i = 0; i < lines.length; i++) { prefix[i] = size; size += lines[i]?.length ?? 0; }
  prefix[lines.length] = size;
  const pairs = new Uint32Array(size);
  for (let i = 0; i < lines.length; i++) { const l = lines[i]; if (l) pairs.set(l, prefix[i]!); }
  return { prefix, pairs };
}

/** cyrb53: a fast 53-bit string hash for cache keys; records still compare the full text. */
export function textHash(text: string): string {
  const parts = textHashParts(text);
  let r = parts.next();
  while (!r.done) r = parts.next();
  return r.value;
}

const HASH_PIECE = 1 << 16;
const JOIN_PIECE = 1 << 12;

/** textHash in pieces of HASH_PIECE units, so a long text can be hashed across short tasks. */
export function* textHashParts(text: string): Generator<void, string> {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let at = 0; at < text.length; at += HASH_PIECE) {
    const end = Math.min(text.length, at + HASH_PIECE);
    for (let i = at; i < end; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    if (end < text.length) yield;
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** joinLines and textHash for a cache record, in pieces; the caller resumes it across tasks. */
export function* recordParts(lines: readonly (Uint32Array | null)[], text: string): Generator<void, { prefix: Uint32Array<ArrayBuffer>; pairs: Uint32Array<ArrayBuffer>; hash: string }> {
  const prefix = new Uint32Array(lines.length + 1);
  let size = 0;
  for (let i = 0; i < lines.length; i++) { prefix[i] = size; size += lines[i]?.length ?? 0; }
  prefix[lines.length] = size;
  const pairs = new Uint32Array(size);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l) pairs.set(l, prefix[i]!);
    if (i % JOIN_PIECE === JOIN_PIECE - 1) yield;
  }
  const hash = yield* textHashParts(text);
  return { prefix, pairs, hash };
}
