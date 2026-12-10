// Scanner sources vscode-textmate 9.3.2 can pass for a grammar, derived the
// way its RegExpSource builds them (rule.ts 590-730): the \z rewrite, then
// the four \A/\G anchor variants. Order is first sighting in a walk of the
// parsed grammar in property order, which ECMAScript fixes for JSON.parse
// output. Shared by the runtime loader and tools/buildAssetG.ts (BA keys.ts;
// RE2 confirmed the keys equal vscode-textmate's own).
export function scannerKeys(grammar: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (source: string): void => {
    if (!seen.has(source)) {
      seen.add(source);
      out.push(source);
    }
  };
  const visit = (raw: string): void => {
    let rewritten = "";
    let last = 0;
    let anchored = false;
    for (let index = 0; index < raw.length; index += 1) {
      if (raw[index] === "\\" && index + 1 < raw.length) {
        const next = raw[index + 1];
        if (next === "z") {
          rewritten += `${raw.substring(last, index)}$(?!\\n)(?<!\\n)`;
          last = index + 2;
        } else if (next === "A" || next === "G") anchored = true;
        index += 1;
      }
    }
    const source = last === 0 ? raw : rewritten + raw.substring(last);
    add(source);
    if (!anchored) return;
    for (let mode = 0; mode < 4; mode += 1) {
      const allowA = mode >= 2;
      const allowG = (mode & 1) === 1;
      let variant = "";
      for (let index = 0; index < source.length; index += 1) {
        const unit = source[index]!;
        variant += unit;
        if (unit === "\\" && index + 1 < source.length) {
          index += 1;
          const next = source[index]!;
          variant += next === "A" ? (allowA ? "A" : "￿") : next === "G" ? (allowG ? "G" : "￿") : next;
        }
      }
      add(variant);
    }
  };
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    for (const key in record) {
      const child = record[key];
      if (typeof child === "string") {
        if (key === "match" || key === "begin" || key === "end" || key === "while") visit(child);
      } else walk(child);
    }
  };
  walk(grammar);
  return out;
}

/**
 * Binding of the key list (RE2): two FNV-1a lanes over every key's code units
 * with a separator, plus the count. Asset G carries the build's value, so a
 * derivation that differs at run time fails at init, where the selector can
 * still fall back, instead of mid-document.
 */
export function keyListHash(keys: readonly string[]): string {
  let a = 0x811c9dc5;
  let b = 0x050c5d1f;
  for (const key of keys) {
    for (let index = 0; index < key.length; index += 1) {
      const unit = key.charCodeAt(index);
      a = Math.imul(a ^ unit, 0x01000193);
      b = Math.imul(b ^ unit, 0x01000193);
    }
    a = Math.imul(a ^ 0x10000, 0x01000193);
    b = Math.imul(b ^ 0x2a2a2, 0x01000193);
  }
  return `${keys.length}:${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}
