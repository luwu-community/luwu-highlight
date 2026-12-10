import type { LineRecord } from "./document.ts";

/** Exact results keyed by (entering state id, line text); shared by every document of one grammar. */
export class LineCache {
  private readonly map = new Map<string, LineRecord>();
  // Insertion order as a ring so eviction is O(1); evicting via map.keys().next() re-walks every deleted slot and goes quadratic on huge files
  private readonly order: (string | undefined)[];
  private head = 0;
  hits = 0;
  constructor(private readonly maxEntries: number, readonly maxLineLength: number) {
    this.order = new Array<string | undefined>(Math.max(0, maxEntries));
  }

  get(stateId: number, text: string): LineRecord | undefined {
    const hit = this.map.get(`${stateId}\u0000${text}`);
    if (hit !== undefined) this.hits++;
    return hit;
  }

  /** Only exact records belong here; the record's tm iteration record is dropped to bound memory. */
  set(stateId: number, rec: LineRecord): void {
    if (rec.text.length > this.maxLineLength || this.maxEntries <= 0) return;
    const key = `${stateId}\u0000${rec.text}`;
    const old = this.map.get(key);
    if (old !== undefined && (old.pairs !== null || rec.pairs === null)) return;
    if (old === undefined) {
      const evicted = this.order[this.head];
      if (evicted !== undefined) this.map.delete(evicted);
      this.order[this.head] = key;
      this.head = (this.head + 1) % this.maxEntries;
    }
    this.map.set(key, rec.tm === undefined ? rec : { text: rec.text, enter: rec.enter, exit: rec.exit, pairs: rec.pairs, tm: undefined });
  }

  get size(): number { return this.map.size; }
  /** Every cached record (tests verify each is an exact result). */
  records(): IterableIterator<LineRecord> { return this.map.values(); }
  clear(): void {
    this.map.clear();
    this.order.fill(undefined);
    this.head = 0;
  }
}
