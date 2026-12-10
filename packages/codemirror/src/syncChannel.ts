// The SharedArrayBuffer synchronous call (N4 idea 1), redesigned for RA2's
// findings. Requests always travel as ordinary ordered messages, so the worker
// sees one request stream; the shared buffer is only a reply rendezvous. The
// page spins on it up to a deadline; a miss flips the slot to ABANDONED with a
// compare-exchange and the worker then posts the same replies as messages, so
// nothing is dropped and no buffer is rewritten while the worker reads it.
import type { EngineReply, SharedChannel, SpanBatch, StateEntry } from "./protocol.ts";

export const Ctl = { State: 0, Seq: 1, Urgent: 2, Words: 8 } as const;
export const Slot = { Idle: 0, Pending: 1, Done: 2, Abandoned: 3 } as const;
const TOO_BIG = 0xffffffff;
const KINDS = ["visible", "pull", "background", "provisional"] as const;

export function createSharedChannel(replyWords: number): SharedChannel {
  return {
    ctl: new Int32Array(new SharedArrayBuffer(Ctl.Words * 4)),
    data: new Uint32Array(new SharedArrayBuffer(replyWords * 4)),
  };
}

export const syncAvailable = (): boolean =>
  (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true && typeof SharedArrayBuffer === "function" && typeof Atomics === "object";

// ---------- page side ----------
/** Edit calls and the gate's probes are counted apart, so misses stay the count of edits whose reply came late. */
export interface SyncStats { calls: number; hits: number; misses: number; tooBig: number; busy: number; spinMs: number; probes: number; probeHits: number; probeSpinMs: number }

export class SyncCaller {
  private seq = 0;
  private probing = false;
  readonly stats: SyncStats = { calls: 0, hits: 0, misses: 0, tooBig: 0, busy: 0, spinMs: 0, probes: 0, probeHits: 0, probeSpinMs: 0 };
  constructor(private readonly ch: SharedChannel) {}

  /** False while an abandoned call is still being answered; the caller then goes async. */
  idle(): boolean { return Atomics.load(this.ch.ctl, Ctl.State) === Slot.Idle; }

  /**
   * Opens a slot and returns its sequence number; the caller posts the request
   * with it, then calls `wait`. Returns 0 when the slot is busy.
   */
  open(probe = false): number {
    const { ctl } = this.ch;
    if (Atomics.load(ctl, Ctl.State) !== Slot.Idle) { this.stats.busy++; return 0; }
    const seq = ++this.seq;
    Atomics.store(ctl, Ctl.Seq, seq);
    Atomics.store(ctl, Ctl.State, Slot.Pending);
    Atomics.add(ctl, Ctl.Urgent, 1);
    if (probe) this.stats.probes++; else this.stats.calls++;
    this.probing = probe;
    return seq;
  }

  /** Spins until the worker answers or the deadline passes; null means the replies will come as messages. */
  wait(deadlineMs: number): EngineReply[] | null {
    const { ctl } = this.ch, s = this.stats, probe = this.probing;
    const t0 = performance.now(), end = t0 + deadlineMs;
    while (Atomics.load(ctl, Ctl.State) === Slot.Pending && performance.now() < end) { /* spin */ }
    let st = Atomics.load(ctl, Ctl.State);
    if (st === Slot.Pending) {
      st = Atomics.compareExchange(ctl, Ctl.State, Slot.Pending, Slot.Abandoned);
      if (st === Slot.Pending) {
        if (probe) s.probeSpinMs += performance.now() - t0; else { s.misses++; s.spinMs += performance.now() - t0; }
        return null;
      }
    }
    if (probe) s.probeSpinMs += performance.now() - t0; else s.spinMs += performance.now() - t0;
    // st is Done: the worker filled the reply area before its compare-exchange.
    const replies = decode(this.ch.data);
    Atomics.store(ctl, Ctl.State, Slot.Idle);
    if (!replies) { s.tooBig++; return null; }
    if (probe) s.probeHits++; else s.hits++;
    return replies;
  }
}

export interface SyncGateTuning { readonly syncMissLimit: number; readonly syncProbeFirstMs: number; readonly syncProbeMaxMs: number }

/**
 * Whether an edit may wait on the shared reply. After syncMissLimit misses in a row the wait is parked: edits take
 * the worker's reply as a message, and a short probe in a quiet moment tries the wait again, after a pause that
 * doubles with each failed probe.
 */
export class SyncGate {
  parked = false;
  /** While parked: the earliest time of the next probe. */
  probeAt = 0;
  readonly stats = { parks: 0, probes: 0, returns: 0 };
  private misses = 0;
  private pause: number;

  constructor(private readonly tuning: SyncGateTuning) { this.pause = tuning.syncProbeFirstMs; }

  hit(): void { this.misses = 0; }

  /** True when this miss parks the wait. */
  miss(now: number): boolean {
    if (this.parked || ++this.misses < this.tuning.syncMissLimit) return false;
    this.parked = true;
    this.stats.parks++;
    this.probeAt = now + this.pause;
    return true;
  }

  probed(hit: boolean, now: number): void {
    this.stats.probes++;
    if (hit) {
      this.parked = false;
      this.misses = 0;
      this.pause = this.tuning.syncProbeFirstMs;
      this.stats.returns++;
      return;
    }
    this.pause = Math.min(this.pause * 2, this.tuning.syncProbeMaxMs);
    this.probeAt = now + this.pause;
  }
}

// ---------- worker side ----------
/**
 * Delivers the replies of sync request `seq`: through the shared area when the
 * page is still waiting, otherwise (abandoned, or too big) as messages.
 */
export function deliverSync(ch: SharedChannel, seq: number, replies: { reply: EngineReply; transfer: Transferable[] }[], post: (r: EngineReply, t: Transferable[]) => void): "shared" | "posted" {
  const { ctl, data } = ch;
  if (Atomics.load(ctl, Ctl.Seq) !== seq || Atomics.load(ctl, Ctl.State) !== Slot.Pending) {
    for (const r of replies) post(r.reply, r.transfer);
    if (Atomics.load(ctl, Ctl.Seq) === seq && Atomics.load(ctl, Ctl.State) === Slot.Abandoned) Atomics.store(ctl, Ctl.State, Slot.Idle);
    return "posted";
  }
  const fits = encode(data, replies.map(r => r.reply));
  if (!fits) {
    // Post first: the page reads Done + TOO_BIG and then waits for these messages.
    for (const r of replies) post(r.reply, r.transfer);
    data[0] = TOO_BIG;
  }
  const prev = Atomics.compareExchange(ctl, Ctl.State, Slot.Pending, Slot.Done);
  if (prev === Slot.Pending) return fits ? "shared" : "posted";
  // The page gave up between our check and the exchange.
  if (fits) for (const r of replies) post(r.reply, r.transfer);
  Atomics.store(ctl, Ctl.State, Slot.Idle);
  return "posted";
}

// ---------- wire format (32-bit words) ----------
// [count] then per reply: 1 = states (byte length, UTF-8 JSON), 2 = batch, 3 = settled, 4 = other (UTF-8 JSON).
const enc = new TextEncoder(), dec = new TextDecoder();

function encode(data: Uint32Array, replies: readonly EngineReply[]): boolean {
  let p = 1;
  const room = (n: number) => p + n <= data.length;
  const putBytes = (bytes: Uint8Array): boolean => {
    const words = (bytes.length + 3) >>> 2;
    if (!room(1 + words)) return false;
    data[p++] = bytes.length;
    const padded = new Uint8Array(words * 4);
    padded.set(bytes);
    data.set(new Uint32Array(padded.buffer), p);
    p += words;
    return true;
  };
  for (const r of replies) {
    if (!room(1)) return false;
    if (r.t === "states") { data[p++] = 1; if (!putBytes(enc.encode(JSON.stringify(r.entries)))) return false; }
    else if (r.t === "batch") {
      const n = r.lineCount;
      if (!room(12 + (n + 1) + n + r.pairs.length)) return false;
      data[p++] = 2;
      data[p++] = r.docId; data[p++] = r.version; data[p++] = KINDS.indexOf(r.kind); data[p++] = r.firstLine;
      data[p++] = n; data[p++] = r.startState; data[p++] = (r.exact ? 1 : 0) | (r.statesOnly ? 2 : 0) | (r.layout === "wide" ? 4 : 0);
      data[p++] = r.exactTo; data[p++] = r.lineTotal; data[p++] = r.pairs.length;
      data.set(r.prefix, p); p += n + 1;
      data.set(r.endStates, p); p += n;
      data.set(r.pairs, p); p += r.pairs.length;
    } else if (r.t === "settled") {
      if (!room(4)) return false;
      data[p++] = 3; data[p++] = r.docId; data[p++] = r.version; data[p++] = r.lineTotal;
    } else { data[p++] = 4; if (!putBytes(enc.encode(JSON.stringify(r)))) return false; }
  }
  data[0] = replies.length;
  return true;
}

function decode(data: Uint32Array): EngineReply[] | null {
  const count = data[0]!;
  if (count === TOO_BIG) return null;
  const out: EngineReply[] = [];
  let p = 1;
  const getBytes = (): string => {
    const len = data[p++]!, words = (len + 3) >>> 2;
    const bytes = new Uint8Array(words * 4);
    new Uint32Array(bytes.buffer).set(data.subarray(p, p + words));
    p += words;
    return dec.decode(bytes.subarray(0, len));
  };
  for (let i = 0; i < count; i++) {
    const tag = data[p++];
    if (tag === 1) out.push({ t: "states", entries: JSON.parse(getBytes()) as StateEntry[] });
    else if (tag === 2) {
      const docId = data[p++]!, version = data[p++]!, kind = KINDS[data[p++]!]!, firstLine = data[p++]!, n = data[p++]!;
      const startState = data[p++]!, flags = data[p++]!, exactTo = data[p++]!, lineTotal = data[p++]!, np = data[p++]!;
      const prefix = data.slice(p, p + n + 1); p += n + 1;
      const endStates = data.slice(p, p + n); p += n;
      const pairs = data.slice(p, p + np); p += np;
      const b: SpanBatch = {
        t: "batch", docId, version, kind, firstLine, lineCount: n, pairs, prefix, startState, endStates,
        exact: (flags & 1) !== 0, statesOnly: (flags & 2) !== 0, layout: flags & 4 ? "wide" : "pairs", exactTo, lineTotal,
      };
      out.push(b);
    } else if (tag === 3) out.push({ t: "settled", docId: data[p++]!, version: data[p++]!, lineTotal: data[p++]! });
    else out.push(JSON.parse(getBytes()) as EngineReply);
  }
  return out;
}
