// The CodeMirror 6 extension. Per view, a Controller mirrors the document into a
// SpanStore and builds mark decorations for the visible ranges only (CodeMirror's
// own TreeHighlighter pattern; the view diffs them). Edited visible lines are
// coloured inside the edit's own update, by the sync call when the page is
// cross-origin isolated, else by the page engine; the worker does the rest.
// A Highlighter serves many views on one worker, each with its own target
// (grammar); a hidden view sends the worker nothing until it is shown again.
import { RangeSetBuilder, StateEffect, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { DEBUG_BUILD, resolveFeatures, TUNING, type EditorFeatures } from "./features.ts";
import { PageEngine, StateTable, type PageGrammar, type PageRun } from "@luwu/highlight-engine/page";
import type { EditRequest, EngineReply, EngineRequest, HostDebug, HostMessage, LineSplice, SharedChannel } from "./protocol.ts";
import { COMMENT_ROLE, ROLE_LIMIT, roleMark, roleTheme } from "./roles.ts";
import { afterNextPaint, makeTaskQueue } from "./schedule.ts";
import { warmText } from "@luwu/highlight-engine/warmText";
import { SpanStore } from "@luwu/highlight-engine/client";
import { createSharedChannel, SyncCaller, SyncGate, syncAvailable } from "./syncChannel.ts";

export interface HighlighterOptions {
  /** The engine worker, running startWorkerHost (LOAD starts it early from the page head). */
  readonly worker: Worker;
  /** Page-side grammar of a target ("" when views name none) for the split topology; without it the page engine is off. */
  readonly pageGrammar?: (target: string) => Promise<PageGrammar>;
  /** Debug builds only. */
  readonly features?: Partial<EditorFeatures>;
  /** Debug builds only. */
  readonly debug?: HostDebug & { readonly syncDeadlineMs?: number };
  /** Called with the worker's grammar identity when it is ready (LOAD drops paint seeds of another identity). */
  readonly onReady?: (identity: string) => void;
  /**
   * Guessed colours: provisional batches and old spans mapped through an edit until the exact answer lands.
   * On by default; false gives exact colours only. Change it later with `Highlighter.setGuess`.
   */
  readonly guess?: boolean;
  /**
   * Roles the page's palette draws exactly as plain text (its colour, no other style): their spans get no mark, so
   * each line carries fewer DOM nodes. Every other role keeps its own mark; the comment role cannot be listed.
   * Change it later with `Highlighter.setPlainRoles`.
   */
  readonly plainRoles?: readonly number[];
}

export interface LuwuHighlightingOptions extends HighlighterOptions {
  /** The grammar of this extension's views, on a worker that serves several (hostDocumentEngines). */
  readonly target?: string;
}

export type Topology = "sync" | "split" | "async";

export interface EditorStats {
  edits: number;
  pageRuns: number;
  pageStops: Record<string, number>;
  refreshes: number;
  deferredRefreshes: number;
  batches: number;
  warmLines: number;
  /** Seeded lines (prerender, persisted cache) replaced by an edit before the engine answered. */
  seedDroppedOnEdit: number;
  /** Provisional (guessed-state) batches applied. */
  provisionalBatches: number;
}

const refresh = StateEffect.define<null>();

/** Per target: the worker's end states, decoded by that grammar, the page engine running it, and its refused views. */
interface TargetLink {
  readonly table: StateTable;
  page: PageEngine | null;
  /** Views whose open the worker refused, until they open again. */
  readonly refused: Set<Controller>;
  /** The page grammar failed: the worker answers alone until the next retry makes it again. */
  pageFailed: boolean;
}

/** One per Worker: init, the shared reply area, and per target the state table and the page engine. */
class WorkerLink {
  readonly controllers = new Map<number, Controller>();
  private readonly targets = new Map<string, TargetLink>();
  readonly sync: SyncCaller | null;
  /** Parks the sync wait while it keeps missing; null without the sync topology or the syncPark switch. */
  readonly gate: SyncGate | null;
  readonly topology: Topology;
  identity = "";
  /** Sync calls that missed the deadline, and how many of their replies arrived later as messages. */
  readonly fallback = { misses: 0, late: 0 };
  /** `${docId}:${version}` of edits whose sync call missed; cleared when the late visible reply lands. */
  readonly missed = new Set<string>();
  /** The last edit's time and view: a probe waits for a quiet moment and asks for that view. */
  lastEdit = 0;
  lastController: Controller | null = null;
  private probeTimer: ReturnType<typeof setTimeout> | undefined;
  private probeQueued = false;
  private nextDoc = 1;

  constructor(readonly worker: Worker, readonly features: EditorFeatures, readonly options: HighlighterOptions) {
    let shared: SharedChannel | null = null;
    if (features.syncCall && syncAvailable()) shared = createSharedChannel(TUNING.syncReplyWords);
    this.sync = shared ? new SyncCaller(shared) : null;
    this.gate = this.sync && features.syncPark ? new SyncGate(TUNING) : null;
    this.topology = shared ? "sync" : features.pageEngine && options.pageGrammar ? "split" : "async";
    const debug: HostDebug = DEBUG_BUILD && options.debug ? { syncDelayMs: options.debug.syncDelayMs } : {};
    worker.addEventListener("message", (e: MessageEvent) => this.onReply(e.data as EngineReply));
    this.send({ k: "init", shared, debug, provisional: features.provisionalPaint });
  }

  /** A target's link, made on first use; its page grammar loads then, so a target nobody opens costs nothing. */
  target(name: string): TargetLink {
    let t = this.targets.get(name);
    if (t !== undefined) return t;
    const made: TargetLink = { table: new StateTable(), page: null, refused: new Set(), pageFailed: false };
    this.targets.set(name, made);
    this.loadPage(made, name);
    return made;
  }

  /** The split topology's page grammar; a failure is reported once per attempt and left for the next retry. */
  private loadPage(t: TargetLink, name: string): void {
    if (this.topology !== "split") return;
    this.options.pageGrammar!(name).then(g => { t.table.attach(g); t.page = new PageEngine(g, t.table, { budgetMs: TUNING.pageBudgetMs, maxLineLength: TUNING.pageMaxLineLength }); this.warmPage(g); },
      (err: unknown) => { t.pageFailed = true; console.error(`luwu: page grammar${name ? ` of ${name}` : ""} failed, the worker answers alone`, err); });
  }

  readonly stats: EditorStats = { edits: 0, pageRuns: 0, pageStops: {}, refreshes: 0, deferredRefreshes: 0, batches: 0, warmLines: 0, seedDroppedOnEdit: 0, provisionalBatches: 0 };

  /**
   * N5 warm-up on the page: a cold page grammar compiles scanners on first use,
   * which can push a page run past its budget (a flip key un-flipping a screen).
   * Tokenize ENG's fixed warm text in short background tasks after the next paint.
   */
  private warmPage(g: PageGrammar): void {
    const lines = warmText().split(/\r?\n/), post = makeTaskQueue("background");
    let i = 0, state = g.initial;
    const slice = (): void => {
      const end = performance.now() + 3;
      while (i < lines.length && performance.now() < end) { state = g.tokenizeLinePacked(lines[i]!, state).endState; i++; this.stats.warmLines++; }
      if (i < lines.length) post(slice);
    };
    afterNextPaint(() => post(slice));
  }

  docId(): number { return this.nextDoc++; }

  /** An edit's sync call answered in time, or not; a miss that parks the wait schedules its probe. */
  syncOutcome(inTime: boolean): void {
    if (!this.gate) return;
    if (inTime) this.gate.hit();
    else if (this.gate.miss(performance.now())) this.scheduleProbe(this.gate.probeAt - performance.now());
  }

  /** While parked, an edit re-arms a probe that stopped for want of a live view. */
  keepProbing(): void {
    if (this.gate?.parked && !this.probeQueued) this.scheduleProbe(this.gate.probeAt - performance.now());
  }

  private scheduleProbe(delayMs: number): void {
    clearTimeout(this.probeTimer);
    this.probeQueued = true;
    this.probeTimer = setTimeout(() => this.probe(), Math.max(0, delayMs));
  }

  /** In idle time after a quiet spell, one short sync call; an answer in time returns edits to the wait. */
  private probe(): void {
    this.probeQueued = false;
    const gate = this.gate!, sync = this.sync!;
    if (!gate.parked) return;
    const quiet = performance.now() - this.lastEdit;
    if (quiet < TUNING.syncProbeQuietMs || !sync.idle()) { this.scheduleProbe(Math.max(TUNING.syncProbeQuietMs - quiet, 50)); return; }
    const run = (): void => {
      this.probeQueued = false;
      const ctl = this.lastController;
      if (!gate.parked || !ctl || this.controllers.get(ctl.docId) !== ctl || !ctl.shown) return;
      if (performance.now() - this.lastEdit < TUNING.syncProbeQuietMs || !sync.idle()) { this.scheduleProbe(TUNING.syncProbeQuietMs); return; }
      gate.probed(ctl.probe(sync, TUNING.syncProbeMs), performance.now());
      if (gate.parked) this.scheduleProbe(gate.probeAt - performance.now());
    };
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (idle) { this.probeQueued = true; idle(run, { timeout: 1000 }); } else run();
  }

  /**
   * Opens again the shown views whose open the worker refused, of one target or of all: their opens reach the worker
   * together, so it makes each target's engine once for all of them. A hidden one opens when shown. A page grammar
   * that failed is made again.
   */
  retry(target?: string): void {
    for (const name of target === undefined ? [...this.targets.keys()] : [target]) {
      const t = this.targets.get(name);
      if (t === undefined) continue;
      if (t.pageFailed) { t.pageFailed = false; this.loadPage(t, name); }
      for (const c of [...t.refused]) c.openNow();
    }
  }

  send(m: HostMessage): void { this.worker.postMessage(m); }
  post(req: EngineRequest, sync?: number): void { this.send(sync ? { k: "req", req, sync } : { k: "req", req }); }

  onReply(r: EngineReply, inUpdate = false): void {
    switch (r.t) {
      case "states": this.target(r.target ?? "").table.add(r.entries); return;
      case "batch": case "settled": this.controllers.get(r.docId)?.onReply(r, inUpdate); return;
      case "ready": this.identity = r.identity; this.options.onReady?.(r.identity); return;
      case "error": {
        // The one report of an error. A refused open is reported for a view still here, which sends nothing until it
        // opens again; a view destroyed before its answer came has nothing to report.
        const refused = r.code === "ENG_NO_TARGET" && r.docId !== null ? this.controllers.get(r.docId) ?? null : undefined;
        if (refused === null) return;
        console.error(`luwu engine: ${r.code}: ${r.message}`);
        refused?.refuse();
        return;
      }
    }
  }
}

const links = new WeakMap<Worker, WorkerLink>();
const controllers = new WeakMap<EditorView, Controller>();
/** A destroyed controller's spans, for the one that replaces it in the same update; dropped after that update. */
const handoffs = new WeakMap<EditorView, { readonly doc: Text; readonly pairs: readonly (Uint32Array | null)[] }>();
const NO_SPANS = new Uint32Array(0);

interface Group { a0: number; a1: number; b0: number; b1: number }

export class Controller {
  readonly docId: number;
  readonly store = new SpanStore();
  /** Shared by every view on the same worker. */
  readonly stats: EditorStats;
  readonly link: WorkerLink;
  private readonly tl: TargetLink;
  private scrollTop = 0;
  private clientHeight = 0;
  private sentVp: [number, number] = [-1, -1];
  private refreshQueued = false;
  private inputFrame = false;
  private inputSeq = 0;
  lastRun: PageRun | null = null;
  /** Worker batches this view applied (a paint seed is only worth taking before the first). */
  batchesApplied = 0;
  private guessOn: boolean;
  /** The guess switch as the worker last heard it. */
  private sentGuess: boolean;
  private opened = false;
  /** The view's seeds are colours carried from another target or worker, which a refusal drops. */
  private carried = false;
  /** Opens sent that a refusal may still answer: a view is refused only when its last one is. */
  private opensOut = 0;
  private refused = false;
  private destroyed = false;
  private shownNow = true;
  /** Edits made while hidden, sent as one edit when shown; "reopen" once they outgrow the document. */
  private deferred: LineSplice[] | "reopen" | null = null;
  private deferredLines = 0;
  /** Replies applied while hidden: the view repaints when shown. */
  private dirty = false;
  private readonly settledListeners = new Set<(version: number) => void>();
  /** The text the store follows: the view's as of the last update this controller saw. */
  private doc: Text;

  constructor(readonly view: EditorView, readonly highlighter: Highlighter, readonly target: string) {
    const link = highlighter.link;
    this.link = link;
    this.tl = link.target(target);
    this.guessOn = this.sentGuess = highlighter.guess;
    this.docId = link.docId();
    this.stats = link.stats;
    link.controllers.set(this.docId, this);
    controllers.set(view, this);
    this.scrollTop = view.scrollDOM.scrollTop;
    this.clientHeight = view.scrollDOM.clientHeight || 600;
    view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
    this.doc = view.state.doc;
    this.store.reset(view.state.doc.lines, 0);
    // Moved to another target or worker, the view keeps its colours as seeds until the new engine's exact values arrive
    // or the new target refuses it.
    const carried = handoffs.get(view);
    if (carried !== undefined && carried.doc === this.doc) {
      handoffs.delete(view);
      this.carried = this.store.seed(carried.pairs.map(p => p ?? NO_SPANS)) > 0;
    }
    // A view hidden right after it is made (setVisible in the same task) never opens until shown.
    queueMicrotask(() => this.open());
  }

  /** Any open of a target is also a retry for its other refused views. */
  private open(): void {
    if (this.openNow()) this.link.retry(this.target);
  }

  /** Sends the open with the text as it is now, unless destroyed, hidden or open; false when nothing was sent. */
  openNow(): boolean {
    if (this.opened || this.destroyed || !this.shownNow) return false;
    this.opened = true;
    if (this.refused) { this.refused = false; this.tl.refused.delete(this); }
    this.postOpen();
    return true;
  }

  /**
   * The worker refused an open: once it has answered every open sent, the view sends nothing until it opens again, and
   * drops the colours it carried from another target; its own target's seeds stay.
   */
  refuse(): void {
    if (this.opensOut > 0) this.opensOut--;
    if (this.opensOut > 0 || !this.opened || this.destroyed) return;
    if (this.carried) { this.carried = false; this.dropSeeds(); }
    this.opened = false;
    this.refused = true;
    this.deferred = null;
    this.deferredLines = 0;
    this.tl.refused.add(this);
  }

  /** The whole text at the store's version, also to replace a document whose deferred edits outgrew it. */
  private postOpen(): void {
    this.opensOut++;
    const [vpFrom, vpTo] = this.visible(this.view);
    this.sentVp = [vpFrom, vpTo];
    this.sentGuess = this.guessOn;
    this.link.post({
      t: "open", docId: this.docId, version: this.store.version, text: this.view.state.doc.toString(), vpFrom, vpTo,
      wantStates: this.link.topology === "split", guess: this.guessOn, ...(this.target === "" ? {} : { target: this.target }),
    });
  }

  get guess(): boolean { return this.guessOn; }

  /** Run-time switch for guessed colours; the next edit or scroll uses it. A hidden view tells the worker when shown. */
  setGuess(on: boolean): void {
    if (on === this.guessOn) return;
    this.guessOn = on;
    if (this.opened && this.shownNow) { this.sentGuess = on; this.link.post({ t: "guess", docId: this.docId, on }); }
  }

  /** Shown on the page: false while the view's tab is hidden. */
  get shown(): boolean { return this.shownNow; }

  /**
   * The page says when the view is hidden (display: none) and shown again; nothing is inferred from layout. A hidden
   * view sends the worker nothing: its edits compose into one pending change and its replies repaint nothing. Shown
   * again, it sends one message, the change with its viewport and guess switch (or the whole text when the change
   * outgrew the document), which also puts its document first in the worker's background order.
   */
  setVisible(visible: boolean): void {
    if (visible === this.shownNow || this.destroyed) return;
    this.shownNow = visible;
    if (!visible) return;
    if (this.dirty) { this.dirty = false; this.dispatchRefresh(); }
    if (!this.opened) { this.open(); return; }
    const deferred = this.deferred;
    this.deferred = null;
    this.deferredLines = 0;
    if (deferred === "reopen") { this.postOpen(); return; }
    const guess = this.sentGuess !== this.guessOn ? { guess: this.guessOn } : {};
    this.sentGuess = this.guessOn;
    const [vpFrom, vpTo] = this.visible(this.view), version = this.store.version;
    this.sentVp = [vpFrom, vpTo];
    if (deferred !== null) this.link.post({ t: "edit", docId: this.docId, version, changes: deferred, vpFrom, vpTo, ...guess });
    else this.link.post({ t: "viewport", docId: this.docId, version, vpFrom, vpTo, ...guess });
  }

  /** Called with each version the worker settled for this document, and for no other document. */
  onSettled(listener: (version: number) => void): () => void {
    this.settledListeners.add(listener);
    return () => { this.settledListeners.delete(listener); };
  }

  private readonly onScroll = (): void => { this.scrollTop = this.view.scrollDOM.scrollTop; };

  get topology(): Topology { return this.link.topology; }

  destroy(): void {
    this.destroyed = true;
    const handoff = { doc: this.doc, pairs: this.store.pairs };
    handoffs.set(this.view, handoff);
    queueMicrotask(() => { if (handoffs.get(this.view) === handoff) handoffs.delete(this.view); });
    this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
    this.link.controllers.delete(this.docId);
    this.highlighter.controllers.delete(this);
    this.settledListeners.clear();
    this.tl.refused.delete(this);
    // The worker keeps a refused document until it is closed.
    if (this.opened || this.refused) this.link.post({ t: "close", docId: this.docId });
  }

  /** Visible lines, 0-based [from, to), from cached geometry so the update forces no layout. */
  visible(view: EditorView, state = view.state): [number, number] {
    // viewportLineBlocks is the one height query CodeMirror allows during an update.
    const doc = state.doc, blocks = view.viewportLineBlocks;
    const top = Math.max(0, this.scrollTop - view.documentPadding.top), bottom = top + this.clientHeight;
    let a = -1, b = -1;
    for (const blk of blocks) {
      if (blk.bottom <= top) continue;
      if (blk.top >= bottom) break;
      if (a < 0) a = blk.from;
      b = blk.to;
    }
    if (a < 0) { a = view.viewport.from; b = view.viewport.to; }
    const m = TUNING.visibleMargin;
    const from = Math.max(0, doc.lineAt(Math.min(a, doc.length)).number - 1 - m);
    const to = Math.min(doc.lines, doc.lineAt(Math.min(b, doc.length)).number + m);
    return [from, Math.max(from, to)];
  }

  /** The visible range once a scrollIntoView in this update has run. */
  private predictedVisible(u: ViewUpdate): [number, number] {
    let [vf, vt] = this.visible(u.view, u.state);
    if (u.transactions.some(tr => tr.scrollIntoView)) {
      const head = u.state.doc.lineAt(u.state.selection.main.head).number - 1, n = vt - vf;
      if (head >= vt) { vt = Math.min(u.state.doc.lines, head + 1 + TUNING.visibleMargin); vf = Math.max(0, vt - n); }
      else if (head < vf) { vf = Math.max(0, head - TUNING.visibleMargin); vt = Math.min(u.state.doc.lines, vf + n); }
    }
    return [vf, vt];
  }

  edit(u: ViewUpdate): void {
    this.doc = u.state.doc;
    const { splices, groups } = toSplices(u);
    if (!splices.length) return;
    this.stats.edits++;
    const stale = this.link.features.mapStale && this.guessOn ? this.staleSpans(u, groups) : undefined;
    for (const g of groups) for (let i = g.a0; i <= g.a1; i++) if (this.store.isSeed(i)) this.stats.seedDroppedOnEdit++;
    const version = this.store.version + 1;
    this.store.edit(version, splices, stale);
    if (!this.shownNow) this.dirty = true;
    // Not opened yet: the open carries the text as it is then.
    if (!this.opened) return;
    if (!this.shownNow) { this.defer(splices); return; }
    this.inputFrame = true;
    const seq = ++this.inputSeq;
    afterNextPaint(() => { if (seq === this.inputSeq) this.inputFrame = false; });
    const [vf, vt] = this.predictedVisible(u);
    this.sentVp = [vf, vt];
    const req: EditRequest = { t: "edit", docId: this.docId, version, changes: splices, vpFrom: vf, vpTo: vt };
    const editFrom = splices[0]!.from;
    const last = splices[splices.length - 1]!;
    const want = editFrom < vt ? vt - editFrom : 0;
    const small = want > 0 && want <= TUNING.maxSyncLines;
    const sync = this.link.sync;
    this.link.lastEdit = performance.now();
    this.link.lastController = this;
    if (sync && small && sync.idle() && !this.link.gate?.parked) {
      const seq = sync.open();
      this.link.post(req, seq);
      const deadline = DEBUG_BUILD && this.link.options.debug?.syncDeadlineMs !== undefined ? this.link.options.debug.syncDeadlineMs : TUNING.syncDeadlineMs;
      const late = sync.stats.misses;
      const replies = sync.wait(deadline);
      if (replies) for (const r of replies) this.link.onReply(r, true);
      else { this.link.fallback.misses++; this.link.missed.add(`${this.docId}:${version}`); }
      this.link.syncOutcome(sync.stats.misses === late);
      return;
    }
    this.link.keepProbing();
    this.link.post(req);
    const page = this.tl.page;
    if (page && small) {
      const doc = u.state.doc;
      const run = page.run(this.store, i => doc.line(i + 1).text, editFrom, vt, last.from + last.lines.length);
      this.lastRun = run;
      this.stats.pageRuns++;
      if (run.stop) this.stats.pageStops[run.stop] = (this.stats.pageStops[run.stop] ?? 0) + 1;
    }
  }

  /** Splices of consecutive edits chain (each in the coordinates the previous one left), so they join into one edit. */
  private defer(splices: readonly LineSplice[]): void {
    const kept = this.deferred;
    if (kept === "reopen") return;
    for (const sp of splices) this.deferredLines += sp.lines.length + sp.oldTo - sp.from;
    if (this.deferredLines > this.store.lineCount) { this.deferred = "reopen"; return; }
    if (kept === null) this.deferred = [...splices]; else kept.push(...splices);
  }

  viewport(u: ViewUpdate): void {
    if (!this.opened || !this.shownNow) return;
    const [vf, vt] = this.visible(u.view);
    if (vf === this.sentVp[0] && vt === this.sentVp[1]) return;
    this.sentVp = [vf, vt];
    this.link.post({ t: "viewport", docId: this.docId, version: this.store.version, vpFrom: vf, vpTo: vt });
  }

  measured(): void { this.clientHeight = this.view.scrollDOM.clientHeight || this.clientHeight; this.scrollTop = this.view.scrollDOM.scrollTop; }

  /** The sync gate's probe: the current viewport as a sync request, waited on for `deadlineMs`; true when answered in time. */
  probe(sync: SyncCaller, deadlineMs: number): boolean {
    if (!this.opened || !this.shownNow) return false;
    const seq = sync.open(true);
    if (!seq) return false;
    this.link.post({ t: "viewport", docId: this.docId, version: this.store.version, vpFrom: this.sentVp[0], vpTo: this.sentVp[1] }, seq);
    const big = sync.stats.tooBig;
    const replies = sync.wait(deadlineMs);
    if (!replies) return sync.stats.tooBig !== big;
    // Read ahead of queued messages, so applied like an edit's sync replies, then painted.
    let batch = false;
    for (const r of replies) { this.link.onReply(r, true); if (r.t === "batch") batch = true; }
    if (batch) this.dispatchRefresh();
    return true;
  }

  onReply(r: EngineReply, inUpdate: boolean): void {
    // An open the worker answers with colours is never refused.
    this.opensOut = 0;
    if (r.t === "settled") {
      this.store.settle(r.version);
      if (this.store.settledVersion === r.version) for (const l of this.settledListeners) l(r.version);
      return;
    }
    if (r.t !== "batch") return;
    if (!r.exact && !(this.link.features.provisionalPaint && this.guessOn)) return;
    this.stats.batches++;
    this.batchesApplied++;
    if (!r.exact) this.stats.provisionalBatches++;
    if (!inUpdate && r.kind === "visible" && this.link.missed.delete(`${this.docId}:${r.version}`)) this.link.fallback.late++;
    // Sync replies (inUpdate) overtake background batches still queued as messages: they must not prune history.
    const res = this.store.applyBatch(r, !inUpdate);
    if (inUpdate || res.to <= res.from) return;
    if (!this.shownNow) { this.dirty = true; return; }
    const vp = this.view.viewport, doc = this.view.state.doc;
    const l0 = doc.lineAt(vp.from).number - 1, l1 = doc.lineAt(vp.to).number;
    if (res.to <= l0 || res.from >= l1) return;
    const urgent = (r.kind === "visible" || r.kind === "pull" || r.kind === "provisional") && r.version === this.store.version;
    this.requestRefresh(urgent);
  }

  private requestRefresh(urgent: boolean): void {
    if (urgent || !this.link.features.frameCoalesce) { this.dispatchRefresh(); return; }
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    requestAnimationFrame(() => {
      if (this.inputFrame) {
        this.stats.deferredRefreshes++;
        afterNextPaint(() => { this.refreshQueued = false; this.dispatchRefresh(); });
        return;
      }
      this.refreshQueued = false;
      this.dispatchRefresh();
    });
  }

  private dispatchRefresh(): void {
    this.stats.refreshes++;
    this.view.dispatch({ effects: refresh.of(null) });
  }

  /** Repaints now, or when shown. */
  repaint(): void {
    if (this.destroyed) return;
    if (this.shownNow) this.dispatchRefresh(); else this.dirty = true;
  }

  /** Paints a seed (prerender or persisted cache) into lines that hold nothing yet; any edit drops a seeded line. */
  seed(lines: readonly Uint32Array[]): number {
    const n = this.store.seed(lines);
    if (n) this.repaint();
    return n;
  }

  /** Removes every seed (identity mismatch). */
  dropSeeds(): number {
    const n = this.store.dropSeeds();
    if (n) this.repaint();
    return n;
  }

  /** Quiet: the worker settled this version and nothing is queued for the view. */
  idle(): boolean {
    return this.store.settledVersion === this.store.version && !this.refreshQueued && (this.link.sync?.idle() ?? true) && this.store.weakLines() === 0;
  }

  build(view: EditorView): DecorationSet {
    const b = new RangeSetBuilder<Decoration>();
    const doc = view.state.doc, store = this.store, plain = this.highlighter.plain;
    for (const { from, to } of view.visibleRanges) {
      let line = doc.lineAt(from);
      for (;;) {
        const p = store.pairs[line.number - 1];
        if (p) {
          for (let k = 0; k < p.length; k += 2) {
            const role = p[k + 1]! & 255;
            if (plain !== null && plain[role] === 1) continue;
            const s = line.from + p[k]!, e = Math.min(s + (p[k + 1]! >>> 8), line.to);
            const fs = Math.max(s, from), fe = Math.min(e, to);
            if (fe > fs) b.add(fs, fe, roleMark(role));
          }
        }
        if (line.to >= to || line.number >= doc.lines) break;
        line = doc.line(line.number + 1);
      }
    }
    return b.finish();
  }

  /** Old spans of the replaced lines mapped through the change, per new line (one near-right W frame). */
  private staleSpans(u: ViewUpdate, groups: readonly Group[]): (Uint32Array | null)[][] {
    const a = u.startState.doc, bdoc = u.state.doc, out: (Uint32Array | null)[][] = [];
    for (const g of groups) {
      const n = g.b1 - g.b0 + 1;
      const per: number[][] = Array.from({ length: n }, () => []);
      for (let i = g.a0; i <= g.a1; i++) {
        const p = this.store.pairs[i];
        // A seed is exact only while unedited, so it is dropped rather than mapped.
        if (!p || this.store.isSeed(i)) continue;
        const base = a.line(i + 1).from;
        for (let k = 0; k < p.length; k += 2) {
          const role = p[k + 1]! & 255;
          let s = u.changes.mapPos(base + p[k]!, 1);
          const e = u.changes.mapPos(base + p[k]! + (p[k + 1]! >>> 8), -1);
          while (s < e) {
            const line = bdoc.lineAt(s), li = line.number - 1 - g.b0;
            if (li < 0 || li >= n) break;
            const end = Math.min(e, line.to);
            if (end > s) per[li]!.push(s - line.from, ((end - s) << 8) | role);
            s = line.to + 1;
          }
        }
      }
      out.push(per.map(x => (x.length ? Uint32Array.from(x) : null)));
    }
    return out;
  }
}

/** One splice per group of changes sharing lines, in coordinates left by the previous splice. */
function toSplices(u: ViewUpdate): { splices: LineSplice[]; groups: Group[] } {
  const a: Text = u.startState.doc, b: Text = u.state.doc;
  const groups: Group[] = [];
  u.changes.iterChanges((fromA, toA, fromB, toB) => {
    const a0 = a.lineAt(fromA).number - 1, a1 = a.lineAt(toA).number - 1;
    const b0 = b.lineAt(fromB).number - 1, b1 = b.lineAt(toB).number - 1;
    const last = groups[groups.length - 1];
    if (last && a0 <= last.a1) { last.a1 = Math.max(last.a1, a1); last.b1 = Math.max(last.b1, b1); }
    else groups.push({ a0, a1, b0, b1 });
  });
  const splices = groups.map(g => {
    const lines: string[] = [];
    for (let i = g.b0; i <= g.b1; i++) lines.push(b.line(i + 1).text);
    return { from: g.b0, oldTo: g.b0 + (g.a1 - g.a0 + 1), lines };
  });
  return { splices, groups };
}

/** A role-indexed table of the roles drawn as plain text, or null when there are none. */
function plainTable(roles: readonly number[] | undefined): Uint8Array | null {
  if (!roles || roles.length === 0) return null;
  const table = new Uint8Array(ROLE_LIMIT);
  for (const r of roles) {
    if (!Number.isInteger(r) || r < 0 || r >= ROLE_LIMIT) throw new RangeError(`luwu: plainRoles: no role ${r}`);
    // Text inside a comment is always inside a comment span: semantic colours rely on it.
    if (r === COMMENT_ROLE) throw new RangeError("luwu: plainRoles cannot list the comment role");
    table[r] = 1;
  }
  return table;
}

/**
 * The highlighter of one worker's views: one extension per target, and the switches that reach every view it made.
 * Each view is one document; the page creates, shows, hides and destroys the views.
 */
export class Highlighter {
  readonly link: WorkerLink;
  /** Its live views' controllers. */
  readonly controllers = new Set<Controller>();
  private guessOn: boolean;
  private plainRoles: Uint8Array | null;
  private readonly extensions = new Map<string, Extension>();

  constructor(options: HighlighterOptions) {
    let link = links.get(options.worker);
    if (!link) { link = new WorkerLink(options.worker, resolveFeatures(options.features), options); links.set(options.worker, link); }
    this.link = link;
    this.guessOn = options.guess ?? true;
    this.plainRoles = plainTable(options.plainRoles);
  }

  /** The extension for views of `target` ("" on a worker serving one grammar); the same object for the same target. */
  extension(target = ""): Extension {
    let ext = this.extensions.get(target);
    if (ext === undefined) { ext = this.makeExtension(target); this.extensions.set(target, ext); }
    return ext;
  }

  get guess(): boolean { return this.guessOn; }

  /** Guessed colours on or off for every view, current and future. */
  setGuess(on: boolean): void {
    this.guessOn = on;
    for (const c of this.controllers) c.setGuess(on);
  }

  /** Role-indexed: 1 for a role painted with no mark. */
  get plain(): Uint8Array | null { return this.plainRoles; }

  /** The roles the theme in use draws as plain text (see HighlighterOptions.plainRoles); every view repaints. */
  setPlainRoles(roles: readonly number[]): void {
    this.plainRoles = plainTable(roles);
    for (const c of this.controllers) c.repaint();
  }

  /** See Controller.setVisible. */
  setVisible(view: EditorView, visible: boolean): void { controllers.get(view)?.setVisible(visible); }

  /**
   * Opens again every view on this worker whose open the worker refused, hidden ones when shown: the page calls it
   * when what they lacked has arrived. A view of a target opening does the same for that target's views.
   */
  retry(): void { this.link.retry(); }

  /** See Controller.onSettled; a no-op for a view this highlighter does not serve. */
  onSettled(view: EditorView, listener: (version: number) => void): () => void {
    return controllers.get(view)?.onSettled(listener) ?? (() => {});
  }

  /** The worker's grammar identity once it is ready, else "". */
  get identity(): string { return this.link.identity; }
  get topology(): Topology { return this.link.topology; }
  /** Shared by every view on the worker. */
  get stats(): EditorStats { return this.link.stats; }

  private makeExtension(target: string): Extension {
    const hl = this;
    const plugin = ViewPlugin.fromClass(class {
      decorations: DecorationSet;
      readonly ctl: Controller;
      constructor(view: EditorView) {
        this.ctl = new Controller(view, hl, target);
        hl.controllers.add(this.ctl);
        this.decorations = this.ctl.build(view);
      }
      update(u: ViewUpdate): void {
        const ctl = this.ctl;
        if (!ctl.shown) {
          // Repainted when shown; until then the old marks only follow the text.
          if (u.docChanged) { ctl.edit(u); this.decorations = this.decorations.map(u.changes); }
          return;
        }
        if (u.geometryChanged) ctl.measured();
        if (u.docChanged) ctl.edit(u);
        else if (u.viewportChanged || u.geometryChanged) ctl.viewport(u);
        if (u.docChanged || u.viewportChanged || u.transactions.some(tr => tr.effects.some(e => e.is(refresh)))) {
          this.decorations = ctl.build(u.view);
        }
      }
      destroy(): void { this.ctl.destroy(); }
    }, { decorations: v => v.decorations });
    return [plugin, roleTheme];
  }
}

/** A highlighter for the views of one worker; a second one on the same worker shares its link (first options win). */
export function createHighlighter(options: HighlighterOptions): Highlighter { return new Highlighter(options); }

/** The highlighter's extension for one target. One worker can serve many views; each view is one document. */
export function luwuHighlighting(options: LuwuHighlightingOptions): Extension {
  return new Highlighter(options).extension(options.target);
}

/** Debug and test access to a view's controller. */
export function controllerOf(view: EditorView): Controller | undefined { return controllers.get(view); }
