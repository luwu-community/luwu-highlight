// Scoreboard knobs on the production build (A11 needs the cached rows switchable).
import * as features from "../features";
import type { Knobs } from "../protocol";

export interface PageKnobs extends Knobs {
  readonly cache: boolean;
  readonly prerender: boolean;
  /** Check harness only: open /__docs/<name> instead of the default buffer. */
  readonly benchDoc: string | null;
  /** Guessed colours; `guess=0` turns them off at run time. Read even without bench knobs. */
  readonly guess: boolean;
}

export function readKnobs(search: string): PageKnobs {
  const q = features.benchKnobs ? new URLSearchParams(search) : new URLSearchParams();
  const tier = q.get("tier");
  const switchAt = Number(q.get("switchAt") ?? "-1");
  return {
    tier: tier === "core" || tier === "full" || tier === "staged" ? tier : features.stagedCore ? "staged" : "full",
    switchAtCall: Number.isSafeInteger(switchAt) ? switchAt : -1,
    cache: features.persistedCache && q.get("cache") !== "0",
    prerender: features.prerender && q.get("prerender") !== "0",
    benchDoc: q.get("doc"),
    guess: new URLSearchParams(search).get("guess") !== "0",
  };
}
