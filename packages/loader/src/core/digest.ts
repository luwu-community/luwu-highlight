// SHA-256 as lowercase hex, on Web Crypto: the form every pin names.
export async function digestHex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) throw new Error("S3_WEB_CRYPTO_UNAVAILABLE");
  const d = new Uint8Array(await subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  let s = "";
  for (let i = 0; i < d.length; i++) s += (d[i]! < 16 ? "0" : "") + d[i]!.toString(16);
  return s;
}
