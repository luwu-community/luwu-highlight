// The identity a worker reports when ready, which the page's seed gates compare with the one its own build expects.

/** The asset's identity, and the lazy file's hash when the worker serves one, since its targets' colours come from it. */
export const workerIdentity = (asset: string, lazySha256: string): string => (lazySha256 === "" ? asset : `${asset}+${lazySha256}`);
