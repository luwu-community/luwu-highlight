// Staged scanner lib (G1-b): one IOnigLib facade over the minimal exact core and,
// once loaded and canaried, the full engine. Tier choice is per findNextMatchSync
// call, so a switch can land mid-line; both tiers are exact implementations of
// the same (sources, string, position) -> match function, which is what makes
// that safe. Per-tier scanners and strings are created lazily and disposed with
// their facade object.

export interface MatchLike {
  readonly index: number;
  readonly captureIndices: readonly { readonly start: number; readonly end: number; readonly length: number }[];
}
export interface ScannerLike {
  findNextMatchSync(string: any, start: number, options?: number): MatchLike | null;
  dispose?(): void;
}
export interface StringLike { readonly content?: string; dispose?(): void }
export interface OnigLibLike {
  createOnigScanner(sources: string[]): ScannerLike;
  createOnigString(content: string): StringLike;
}

export interface TierStats {
  coreCalls: number;
  fullCalls: number;
  /** Strings created while the full tier was serving long lines. */
  longStrings: number;
  /** Call number of the first full-tier call, or -1. */
  firstFullCall: number;
}

class StagedString implements StringLike {
  core: StringLike | null = null;
  full: StringLike | null = null;
  constructor(readonly content: string, readonly long: boolean) {}
  dispose(): void {
    this.core?.dispose?.();
    this.full?.dispose?.();
    this.core = this.full = null;
  }
}

export class StagedLib implements OnigLibLike {
  readonly stats: TierStats = { coreCalls: 0, fullCalls: 0, longStrings: 0, firstFullCall: -1 };
  private full: OnigLibLike | null = null;
  /** Every call goes to the full tier once this is true; long lines go there as soon as it exists. */
  private switched = false;
  private calls = 0;

  constructor(
    private readonly core: OnigLibLike,
    private readonly longLineChars: number,
    /** Test hook: switch every scanner to the full tier after this many calls (-1: on install). */
    private switchAtCall = -1,
  ) {}

  configure(switchAtCall: number): void {
    this.switchAtCall = switchAtCall;
    if (this.full !== null && switchAtCall < 0) this.switched = true;
  }

  get hasFull(): boolean { return this.full !== null; }

  /** Installs a canaried full tier. */
  installFull(full: OnigLibLike): void {
    this.full = full;
    if (this.switchAtCall < 0) this.switched = true;
  }

  isLong(length: number): boolean { return length >= this.longLineChars; }

  createOnigString(content: string): StringLike {
    const long = this.isLong(content.length);
    if (long && this.full !== null) this.stats.longStrings++;
    return new StagedString(content, long);
  }

  createOnigScanner(sources: string[]): ScannerLike {
    const lib = this;
    let core: ScannerLike | null = null;
    let full: ScannerLike | null = null;
    return {
      findNextMatchSync(value: StagedString | string, start: number, options?: number) {
        const string = typeof value === "string" ? new StagedString(value, lib.isLong(value.length)) : value;
        const n = ++lib.calls;
        const fullLib = lib.full;
        if (fullLib !== null && !lib.switched && lib.switchAtCall >= 0 && n > lib.switchAtCall) lib.switched = true;
        if (fullLib !== null && (lib.switched || string.long)) {
          if (lib.stats.firstFullCall < 0) lib.stats.firstFullCall = n;
          lib.stats.fullCalls++;
          full ??= fullLib.createOnigScanner(sources);
          string.full ??= fullLib.createOnigString(string.content);
          return full.findNextMatchSync(string.full, start, options);
        }
        lib.stats.coreCalls++;
        core ??= lib.core.createOnigScanner(sources);
        string.core ??= lib.core.createOnigString(string.content);
        return core.findNextMatchSync(string.core, start, options);
      },
      dispose() {
        core?.dispose?.();
        full?.dispose?.();
        core = full = null;
      },
    };
  }
}

/** The product canary runs on a LexicalProvider-shaped object; a lib is one minus identity. */
export function asCanaryProvider(lib: OnigLibLike): any {
  return { identity: null, createOnigScanner: (s: readonly string[]) => lib.createOnigScanner([...s]), createOnigString: (c: string) => lib.createOnigString(c), dispose() {} };
}
