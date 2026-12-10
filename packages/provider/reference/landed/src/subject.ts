import type {
  ComplexTypeBoundaryIndex,
  ComplexTypeVariant,
} from "./bounded/complexTypeBoundaryIndex";

declare const matchSubjectBrand: unique symbol;

export interface MatchSubject {
  readonly [matchSubjectBrand]: true;
}

/**
 * Line state lives in private fields of the frozen, property-free subject
 * itself rather than in a WeakMap keyed by it: the same opacity and foreign
 * check, without an ephemeron insert per line and a lookup per read (both
 * costly in V8). Freezing does not affect private fields.
 */
class Subject {
  #content: string | null;
  #unmatchedCaptureOffset: number | undefined = undefined;
  // [base, private], allocated when a line first needs a table.
  #tables: [ComplexTypeBoundaryIndex?, ComplexTypeBoundaryIndex?] | undefined = undefined;

  constructor(content: string) {
    this.#content = content;
    Object.freeze(this);
  }

  static #of(subject: MatchSubject): Subject {
    const value: unknown = subject;
    if (typeof value !== "object" || value === null || !(#content in value)) {
      throw new Error("S3_STRING_FOREIGN");
    }
    return value as Subject;
  }

  static content(subject: MatchSubject): string {
    const content = Subject.#of(subject).#content;
    if (content === null) throw new Error("S3_STRING_DISPOSED");
    return content;
  }

  static unmatchedCaptureOffset(subject: MatchSubject): number {
    const state = Subject.#of(subject);
    if (state.#content === null) throw new Error("S3_STRING_DISPOSED");
    if (state.#unmatchedCaptureOffset !== undefined) {
      return state.#unmatchedCaptureOffset;
    }

    const content = state.#content;
    let unmatched = 0xffff_ffff;
    for (let index = 0; index < content.length; index += 1) {
      if (content.charCodeAt(index) > 0x7f) {
        unmatched = content.length;
        break;
      }
    }

    if (state.#content === null) throw new Error("S3_STRING_DISPOSED");
    state.#unmatchedCaptureOffset = unmatched;
    return unmatched;
  }

  static complexTypeBoundaryIndex(
    subject: MatchSubject,
    variant: ComplexTypeVariant,
    build: (input: string) => ComplexTypeBoundaryIndex,
  ): ComplexTypeBoundaryIndex {
    const state = Subject.#of(subject);
    if (state.#content === null) throw new Error("S3_STRING_DISPOSED");
    const slot = variant === "base" ? 0 : 1;
    const cached = state.#tables?.[slot];
    if (cached !== undefined) return cached;

    const built = build(state.#content);
    if (state.#content === null) throw new Error("S3_STRING_DISPOSED");
    const tables = state.#tables ??= [];
    const published = tables[slot];
    if (published !== undefined) return published;
    tables[slot] = built;
    return built;
  }

  static retainedBoundaryBytes(subject: MatchSubject): number {
    const state = Subject.#of(subject);
    if (state.#content === null || state.#tables === undefined) return 0;
    let bytes = 0;
    for (const table of state.#tables) {
      if (table !== undefined) bytes += table.values.byteLength;
    }
    return bytes;
  }

  static dispose(subject: MatchSubject): void {
    const state = Subject.#of(subject);
    if (state.#content === null) return;
    state.#content = null;
    state.#unmatchedCaptureOffset = undefined;
    state.#tables?.fill(undefined);
    state.#tables = undefined;
  }
}

export function createMatchSubject(content: string): MatchSubject {
  return new Subject(content) as unknown as MatchSubject;
}

export function subjectContent(subject: MatchSubject): string {
  return Subject.content(subject);
}

export function unmatchedCaptureOffset(subject: MatchSubject): number {
  return Subject.unmatchedCaptureOffset(subject);
}

export function getComplexTypeBoundaryIndex(
  subject: MatchSubject,
  variant: ComplexTypeVariant,
  build: (input: string) => ComplexTypeBoundaryIndex,
): ComplexTypeBoundaryIndex {
  return Subject.complexTypeBoundaryIndex(subject, variant, build);
}

export function subjectRetainedBoundaryBytes(subject: MatchSubject): number {
  return Subject.retainedBoundaryBytes(subject);
}

export function disposeMatchSubject(subject: MatchSubject): void {
  Subject.dispose(subject);
}
