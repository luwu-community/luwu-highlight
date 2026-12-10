type EpochState = "live" | "disposing" | "disposed";

export interface ProviderEpoch {
  readonly token: object;
}

// State lives in a private field of the frozen epoch rather than in a WeakMap
// keyed by it; the scanner reads it on every call.
class Epoch implements ProviderEpoch {
  readonly token: object = Object.freeze({});
  #state: EpochState = "live";

  constructor() {
    Object.freeze(this);
  }

  static state(epoch: ProviderEpoch): EpochState | undefined {
    const value: unknown = epoch;
    return typeof value === "object" && value !== null && #state in value
      ? (value as Epoch).#state
      : undefined;
  }

  static setState(epoch: ProviderEpoch, state: EpochState): void {
    (epoch as Epoch).#state = state;
  }
}

export function createProviderEpoch(): ProviderEpoch {
  return new Epoch();
}

export function assertEpochLive(epoch: ProviderEpoch): void {
  if (Epoch.state(epoch) !== "live") {
    throw new Error("S3_PROVIDER_DISPOSED");
  }
}

export function beginEpochDisposal(epoch: ProviderEpoch): boolean {
  if (Epoch.state(epoch) !== "live") return false;
  Epoch.setState(epoch, "disposing");
  return true;
}

export function finishEpochDisposal(epoch: ProviderEpoch): void {
  if (Epoch.state(epoch) !== "disposing") {
    throw new Error("S3_PROVIDER_DISPOSED");
  }
  Epoch.setState(epoch, "disposed");
}
