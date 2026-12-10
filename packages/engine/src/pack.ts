// Contract C2 packing. The reference packer is the oracle's and the stock
// shim's; TM's packed sink must produce the same words (N3 section 2.4).

export interface ScopedToken {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly scopes: readonly string[];
}

/** Lines this long or longer cannot hold their length in 24 bits. */
export const WIDE_LINE_LENGTH = 1 << 24;

const scratch: number[] = [];

/** Span end = next start or line length, empty spans dropped, equal adjacent roles merged, role 0 not emitted. */
export function packTokens(tokens: readonly ScopedToken[], lineLength: number, classify: (scopes: readonly string[]) => number, wide = false): Uint32Array {
  scratch.length = 0;
  let curRole = 0, curStart = 0, curEnd = 0;
  const emit = () => {
    if (curRole === 0 || curEnd <= curStart) return;
    if (wide) scratch.push(curStart, curEnd - curStart, curRole);
    else scratch.push(curStart, ((curEnd - curStart) << 8) | curRole);
  };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    const end = Math.min(t.endIndex, lineLength);
    if (end <= t.startIndex) continue;
    const role = classify(t.scopes);
    if (role === curRole && t.startIndex === curEnd) { curEnd = end; continue; }
    emit();
    curRole = role; curStart = t.startIndex; curEnd = end;
  }
  emit();
  const out = new Uint32Array(scratch.length);
  for (let k = 0; k < scratch.length; k++) out[k] = scratch[k]! >>> 0;
  return out;
}

/** One span covering the whole line with one role (a fast-forwarded line). */
export function uniformPairs(role: number, length: number): Uint32Array {
  return role === 0 || length === 0 ? EMPTY : Uint32Array.of(0, ((length << 8) | role) >>> 0);
}

export const EMPTY = new Uint32Array(0);

export function samePairs(a: Uint32Array | null, b: Uint32Array | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

/** Narrow pairs to wide triples, for a batch that also carries a wide line. */
export function widen(pairs: Uint32Array): Uint32Array {
  const out = new Uint32Array((pairs.length / 2) * 3);
  for (let i = 0, o = 0; i < pairs.length; i += 2, o += 3) {
    out[o] = pairs[i]!; out[o + 1] = pairs[i + 1]! >>> 8; out[o + 2] = pairs[i + 1]! & 0xff;
  }
  return out;
}
