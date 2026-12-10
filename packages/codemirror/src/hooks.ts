// The hooks demo/check.ts drives (window.__ed), shared by the demo page and the assembled site (LOAD's page
// installs them in bench builds): open, place, jump, scroll, paste, first-frame key probes, quiet waits, and
// DOM and store snapshots.
import { EditorState, type Extension, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { controllerOf } from "./extension.ts";

export interface HookOptions {
  /** Extensions of every state `open` creates (the highlighter first). */
  readonly extensions: Extension[];
  readonly lineHeight: number;
  readonly workerReady: () => boolean;
  /** Resolves when the page grammar is attached (split topology). */
  readonly pageReady: () => Promise<void> | null;
}

interface Probe { label: string; frame1: number; result: Promise<Snapshot>; resolve: (s: Snapshot) => void }
interface LineRuns { n: number; runs: number[] }
interface Snapshot { version: number; text: string; lines: LineRuns[]; firstFrame?: boolean; frameStamp?: number }

/** The first-frame probe listener; add it to the view's extensions. */
export function createHooks(opts: Omit<HookOptions, "extensions">): { probe: Extension; install(view: EditorView, extensions: Extension[]): void } {
  let armed: Probe | null = null, live: Probe | null = null, lastProbe: Probe | null = null;
  let view!: EditorView;
  let scrollTop = 0;
  const probe = EditorView.updateListener.of(u => {
    if (!u.docChanged || !live) return;
    const p = live; live = null;
    const doc = u.state.doc;
    requestAnimationFrame(stamp => {
      const s = snapshot(doc);
      s.firstFrame = stamp === p.frame1;
      s.frameStamp = stamp;
      p.resolve(s);
    });
  });
  window.addEventListener("keydown", () => {
    if (!armed) return;
    const p = armed; armed = null; live = p;
    requestAnimationFrame(stamp => { p.frame1 = stamp; });
  }, { capture: true });

  /** Role runs [start, length, role] painted in one .cm-line, merged, default role dropped. */
  function runsOf(lineEl: Element): number[] {
    const out: number[] = [];
    const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
    let offset = 0;
    for (let node = walker.nextNode() as globalThis.Text | null; node; node = walker.nextNode() as globalThis.Text | null) {
      const len = node.data.length;
      let role = 0;
      for (let el = node.parentElement; el && el !== lineEl; el = el.parentElement) {
        const m = /(?:^|\s)lw-r(\d+)(?:\s|$)/.exec(el.className);
        if (m) { role = Number(m[1]); break; }
      }
      if (role && len) {
        const k = out.length;
        if (k && out[k - 1] === role && out[k - 3]! + out[k - 2]! === offset) out[k - 2]! += len;
        else out.push(offset, len, role);
      }
      offset += len;
    }
    return out;
  }

  function visibleLineNumbers(doc: Text): [number, number] {
    const top = Math.max(0, scrollTop - view.documentPadding.top), h = view.scrollDOM.clientHeight;
    const a = view.lineBlockAtHeight(top), b = view.lineBlockAtHeight(top + h - 1);
    return [doc.lineAt(Math.min(a.from, doc.length)).number, doc.lineAt(Math.min(b.from, doc.length)).number];
  }

  function snapshot(doc: Text = view.state.doc): Snapshot {
    const [first, last] = visibleLineNumbers(doc);
    const lines: LineRuns[] = [];
    for (let n = first; n <= last; n++) {
      const pos = doc.line(n).from;
      const at = view.domAtPos(pos);
      let el: Node | null = at.node;
      while (el && !(el instanceof HTMLElement && el.classList.contains("cm-line"))) el = el.parentNode;
      if (!el) { lines.push({ n, runs: [-1] }); continue; }
      lines.push({ n, runs: runsOf(el as Element) });
    }
    return { version: controllerOf(view)?.store.version ?? -1, text: doc.toString(), lines };
  }

  const frame = () => new Promise<number>(r => requestAnimationFrame(r));
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

  return {
    probe,
    install(v: EditorView, extensions: Extension[]) {
      view = v;
      scrollTop = view.scrollDOM.scrollTop;
      view.scrollDOM.addEventListener("scroll", () => { scrollTop = view.scrollDOM.scrollTop; }, { passive: true });
      (globalThis as Record<string, unknown>).__ed = {
        async ready(timeoutMs = 20000) {
          const t0 = performance.now();
          while (!opts.workerReady() && performance.now() - t0 < timeoutMs) await sleep(10);
          const ctl = controllerOf(view)!;
          const pr = opts.pageReady();
          if (ctl.topology === "split" && pr) await pr;
          return { workerReady: opts.workerReady(), topology: ctl.topology, crossOriginIsolated: (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true, ua: navigator.userAgent, identity: ctl.link.identity };
        },
        open(text: string) {
          view.setState(EditorState.create({ doc: text, extensions }));
          view.scrollDOM.scrollTop = 0; scrollTop = 0;
        },
        async waitIdle(timeoutMs = 30000) {
          const t0 = performance.now();
          for (;;) {
            const ctl = controllerOf(view)!;
            if (ctl.idle()) { await frame(); await frame(); if (controllerOf(view)!.idle()) return true; }
            if (performance.now() - t0 > timeoutMs) return false;
            await sleep(5);
          }
        },
        place(line: number, col: number, topLine: number) {
          view.focus();
          view.dispatch({ selection: { anchor: view.state.doc.line(line).from + col } });
          view.scrollDOM.scrollTop = (topLine - 1) * opts.lineHeight; scrollTop = view.scrollDOM.scrollTop;
        },
        jump(line: number) {
          const pos = view.state.doc.line(line).from;
          view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start" }) });
        },
        scroll(px: number) { view.scrollDOM.scrollTop += px; },
        paste(line: number, text: string) {
          const pos = view.state.doc.line(line).from;
          view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, scrollIntoView: true, userEvent: "input.paste" });
        },
        armKey(label: string) {
          let resolve!: (s: Snapshot) => void;
          const result = new Promise<Snapshot>(r => (resolve = r));
          armed = lastProbe = { label, frame1: -1, result, resolve };
        },
        async keyResult(timeoutMs = 2000) {
          if (!lastProbe) return null;
          return Promise.race([lastProbe.result, sleep(timeoutMs).then(() => null)]);
        },
        snapshot: () => snapshot(),
        store() {
          const ctl = controllerOf(view)!;
          return { version: ctl.store.version, text: view.state.doc.toString(), pairs: ctl.store.pairs.map(p => (p ? Array.from(p) : [])) };
        },
        stats() {
          const ctl = controllerOf(view)!;
          const gate = ctl.link.gate;
          return { topology: ctl.topology, stats: ctl.stats, sync: ctl.link.sync?.stats ?? null, gate: gate ? { ...gate.stats, parked: gate.parked } : null, fallback: ctl.link.fallback, pendingLate: ctl.link.missed.size, trustTo: ctl.store.trustTo, lines: ctl.store.lineCount, lastRun: ctl.lastRun };
        },
      };
    },
  };
}
