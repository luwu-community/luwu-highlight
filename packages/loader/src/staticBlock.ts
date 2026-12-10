// Static blocks: a text's exact colours as HTML, shown before any editor exists (the page's prerender, a
// documentation example). The markup is a stable contract:
//   <pre class="lw-static" data-lw-target="TARGET" data-lw-identity="IDENTITY">INNER</pre>
// INNER is each line's text, HTML-escaped (& < >), lines joined by "\n", and every span of a non-default role as
// <span class="rN">TEXT</span> with N the role id (contract C1). Default text and plain roles are bare text, spans
// never nest, and the block carries no style of its own: the page colours .rN with plain class rules.

export const STATIC_BLOCK_CLASS = "lw-static";
export const staticRoleClass = (role: number): string => `r${role}`;

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** INNER for `lines` and their C2 spans (pairs [start, (length << 8) | role]); roles in `plainRoles` stay bare. */
export function staticHtml(lines: readonly string[], spans: readonly ArrayLike<number>[], plainRoles: readonly number[] = []): string {
  const plain = new Set(plainRoles);
  const out: string[] = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!, s = spans[i] ?? [];
    let html = "", at = 0;
    for (let k = 0; k < s.length; k += 2) {
      const role = s[k + 1]! & 255;
      if (plain.has(role)) continue;
      const start = s[k]!, end = start + (s[k + 1]! >>> 8);
      html += `${escapeHtml(line.slice(at, start))}<span class="${staticRoleClass(role)}">${escapeHtml(line.slice(start, end))}</span>`;
      at = end;
    }
    out[i] = html + escapeHtml(line.slice(at));
  }
  return out.join("\n");
}

const escapeAttr = (s: string): string => escapeHtml(s).replace(/"/g, "&quot;");

/** The whole block around INNER; IDENTITY is the build identity of the colours, which a seed from the block checks. */
export function staticBlock(inner: string, target: string, identity: string): string {
  return `<pre class="${STATIC_BLOCK_CLASS}" data-lw-target="${escapeAttr(target)}" data-lw-identity="${escapeAttr(identity)}">${inner}</pre>`;
}

export interface StaticRead {
  /** From the block, or null for INNER alone. */
  readonly target: string | null;
  readonly identity: string | null;
  readonly text: string;
  /** Each line's C2 spans. */
  readonly lines: Uint32Array[];
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'" };
const unescapeHtml = (s: string): string | null => {
  let bad = false;
  const out = s.replace(/&([#a-z0-9]+);/gi, (_, name: string) => ENTITIES[name] ?? ((bad = true), ""));
  return bad ? null : out;
};
const attr = (attrs: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(attrs);
  return m === null ? null : unescapeHtml(m[1]!);
};

/** A block (or INNER) back into its text and spans, in one pass; null for markup outside the contract. */
export function readStaticBlock(markup: string): StaticRead | null {
  let inner = markup, target: string | null = null, identity: string | null = null;
  const block = /^<pre(\s[^>]*)?>([\s\S]*)<\/pre>$/.exec(markup);
  if (block !== null) {
    const attrs = block[1] ?? "";
    if (!(attr(attrs, "class") ?? "").split(/\s+/).includes(STATIC_BLOCK_CLASS)) return null;
    target = attr(attrs, "data-lw-target");
    identity = attr(attrs, "data-lw-identity");
    inner = block[2]!;
  }
  let text = "";
  const lines: Uint32Array[] = [];
  let pairs: number[] = [], lineStart = 0, role = -1, spanStart = 0;
  const close = (): void => { if (role >= 0 && text.length > spanStart) pairs.push(spanStart - lineStart, ((text.length - spanStart) << 8) | role); };
  const token = /<span class="r(\d+)">|<\/span>|<|[^<]+/g;
  for (let m = token.exec(inner); m !== null; m = token.exec(inner)) {
    const t = m[0];
    if (m[1] !== undefined) {
      if (role >= 0) return null;
      role = Number(m[1]);
      if (role > 255) return null;
      spanStart = text.length;
    } else if (t === "</span>") {
      if (role < 0) return null;
      close();
      role = -1;
    } else if (t === "<") {
      return null;
    } else {
      const part = unescapeHtml(t);
      if (part === null) return null;
      for (let at = 0; ;) {
        const nl = part.indexOf("\n", at);
        if (nl < 0) { text += part.slice(at); break; }
        text += part.slice(at, nl);
        close();
        lines.push(Uint32Array.from(pairs));
        pairs = [];
        text += "\n";
        lineStart = spanStart = text.length;
        at = nl + 1;
      }
    }
  }
  if (role >= 0) return null;
  lines.push(Uint32Array.from(pairs));
  return { target, identity, text, lines };
}
