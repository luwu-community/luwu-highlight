// Lines speak only the spec's words; driver.ts binds each word to a public name or records the gap.
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export class Gap {
  constructor(readonly text: string) {}
}
export type Bound<T> = T | Gap;

export interface WorkerLike {
  postMessage(message: unknown, transfer?: unknown): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
  terminate(): void;
  onmessage: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
}

export interface HostClock {
  setTimeout(run: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HeaderRule {
  pattern: string;
  headers: Record<string, string>;
}

export type Target = "luwu" | "luau";

export interface BuildInput {
  outDir: string;
  scratchDir: string;
  publicPath: string;
  defaultDocument: string;
}

// embedHeadScript is item 14's switch; defines hold JSON text.
export interface BuildOutput {
  headScript: string;
  embedHeadScript: string;
  stylesheet: string;
  defines: Record<string, string>;
  headerRules: HeaderRule[];
  identity: unknown;
  prerender(text: string): string | Promise<string>;
}

export interface PageInput {
  worker: WorkerLike;
  clock?: HostClock;
}

export interface PageOutput {
  extension(target?: Target): Extension;
  seed(view: EditorView, from: { prerender?: string }): Promise<unknown>;
  setGuess(on: boolean): void;
  setVisible(view: EditorView, visible: boolean): void;
  onSettled(view: EditorView, listener: (version: unknown) => void): () => void;
  status(): unknown;
  failure(): unknown;
}

// load installs the build's defines before the page module is first imported.
export interface PageFunction {
  load(defines: Record<string, string>): Promise<void>;
  create(input: PageInput): PageOutput;
}

// The views' plugin on one worker, without the page function.
export interface Highlighter {
  extension(target?: Target): Extension;
  setGuess(on: boolean): void;
  setVisible(view: EditorView, visible: boolean): void;
}

// applyTo replays an edit's changes on the text the worker last had.
export interface Request {
  kind: string;
  doc?: unknown;
  version?: unknown;
  text?: string;
  target?: string;
  guess?: boolean;
  viewport?: [number, number];
  applyTo?(text: string): string;
}

// batch covers every line of a document at a version, with no non-default span; statesOnly sends states without spans.
export interface Protocol {
  decoder(): (message: unknown) => Request[];
  batch(doc: unknown, version: unknown, lineCount: number, options: { statesOnly: boolean }): unknown;
  settled(doc: unknown, version: unknown, lineCount: number): unknown;
}

export interface CacheWrite {
  store: string;
  key: unknown;
  value: unknown;
}

export interface ToolRun {
  exitCode: number;
  output: string;
}

export interface TargetGrammar {
  scopeName: string;
  path: string;
}

export interface Driver {
  highlighter: Bound<(options: { worker: WorkerLike }) => Highlighter>;
  roleOfClass: Bound<(className: string) => number | null>;
  staticRoleOfClass: Bound<(className: string) => number | null>;
  targetGrammars: Bound<() => Record<string, TargetGrammar[]>>;
  buildTool: Bound<(args: { outDir: string; env: Record<string, string> }) => Promise<ToolRun>>;
  buildToolWithDependencyRoot: Bound<(args: { outDir: string; dependencyRoot: string; env: Record<string, string> }) => Promise<ToolRun>>;
  build: Bound<(input: BuildInput) => Promise<BuildOutput>>;
  prerender: Bound<(text: string) => Promise<string>>;
  identityGrammars: Bound<(identity: unknown) => Record<string, string[]>>;
  page: Bound<PageFunction>;
  protocol: Bound<Protocol>;
  cacheEntryText: Bound<(write: CacheWrite) => string | null>;
  staticBlockContract: Bound<(markup: string, text: string) => void>;
}

export type Need = keyof Driver;
