import type { LexicalScanner, LexicalString } from "@luwu/lexical-contract";
import { OnigScanner, OnigString } from "vscode-oniguruma";
import { NativeOwner } from "./lifecycle";
import { ownedStringLease } from "./string";

/**
 * The Luwu lexical policy (luwu-ascii-lexical-v1) gives \w, \d, \s and \b
 * their ASCII meaning. The sealed JS plan encodes it as the "WDS" conversion
 * flags; Oniguruma needs the same policy as this scanner prefix, or non-ASCII
 * letters, digits and spaces tokenize differently after a fallback.
 */
export const LUWU_ONIGURUMA_SCANNER_PREFIX = "(?WDS)";

function validateStart(length: number, start: number): void {
  if (!Number.isSafeInteger(start) || start < 0 || start > length) {
    throw new Error("S4_ONIG_START");
  }
}

export function createOwnedScanner(sources: readonly string[], owner: NativeOwner): LexicalScanner {
  owner.assertLive();
  if (!Array.isArray(sources)) throw new Error("S4_ONIG_SOURCES");
  const snapshot = Array.from(sources, source => {
    if (typeof source !== "string") throw new Error("S4_ONIG_SOURCES");
    return LUWU_ONIGURUMA_SCANNER_PREFIX + source;
  });
  // Caller-controlled source reads finish before native allocation.
  owner.assertLive();
  const lease = owner.adopt(new OnigScanner(snapshot), "scanner");
  return Object.freeze({
    findNextMatchSync(value: string | LexicalString, start: number, options: number) {
      // Resolve through the lease; the wrapper must not close over its former owner.
      const owner = lease.ownerForUse();
      const nativeScanner = lease.get();
      if (options !== 0) throw new Error("S4_ONIG_OPTIONS");
      if (typeof value === "string") {
        validateStart(value.length, start);
        const temporary = new OnigString(value);
        try {
          lease.get();
          const result = nativeScanner.findNextMatchSync(temporary, start);
          lease.get();
          return result;
        } finally { temporary.dispose(); }
      }
      const subject = ownedStringLease(value, owner);
      const nativeString = subject.get(owner);
      validateStart(nativeString.content.length, start);
      try {
        const result = nativeScanner.findNextMatchSync(nativeString, start);
        lease.get();
        subject.get(owner);
        return result;
      } catch (error) {
        // TextMate lacks a finally around owned-line tokenization.
        try { subject.dispose(); } catch { /* Preserve the matching error. */ }
        throw error;
      }
    },
    dispose: () => lease.dispose(),
  });
}
