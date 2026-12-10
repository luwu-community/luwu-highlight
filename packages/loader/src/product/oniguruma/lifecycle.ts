interface NativeDisposable { dispose(): void; }
type ResourceKind = "scanner" | "string";

// Package-private: scanners and strings share this one exactly-once native lease.
export class NativeLease<T extends NativeDisposable> {
  private native: T | undefined;
  private owner: NativeOwner | undefined;
  private group: Set<NativeLease<NativeDisposable>> | undefined;

  constructor(native: T, owner: NativeOwner, group: Set<NativeLease<NativeDisposable>>) {
    this.native = native;
    this.owner = owner;
    this.group = group;
    group.add(this);
  }

  get(expectedOwner?: NativeOwner): T {
    if (this.native === undefined || this.owner === undefined) {
      throw new Error("S4_ONIG_RESOURCE_DISPOSED");
    }
    if (expectedOwner !== undefined && expectedOwner !== this.owner) {
      throw new Error("S4_ONIG_FOREIGN_STRING");
    }
    this.owner.assertLive();
    return this.native;
  }

  dispose(): void {
    const native = this.native;
    if (native === undefined) return;
    const group = this.group;
    // Terminal before callbacks; retained wrappers no longer retain native/owner state.
    this.native = undefined;
    this.owner = undefined;
    this.group = undefined;
    // Detach before native callbacks: a child may synchronously dispose its owner.
    // Otherwise the owner would keep revisiting this terminal-but-still-listed lease.
    group?.delete(this);
    native.dispose();
  }

  ownerForUse(): NativeOwner {
    this.get();
    return this.owner!;
  }
}

export class NativeOwner {
  private disposed = false;
  private readonly scanners = new Set<NativeLease<NativeDisposable>>();
  private readonly strings = new Set<NativeLease<NativeDisposable>>();

  assertLive(): void {
    if (this.disposed) throw new Error("S4_ONIG_PROVIDER_DISPOSED");
  }

  adopt<T extends NativeDisposable>(native: T, kind: ResourceKind): NativeLease<T> {
    try { this.assertLive(); }
    catch (error) {
      try { native.dispose(); } catch { /* Preserve the terminal construction error. */ }
      throw error;
    }
    return new NativeLease(native, this, kind === "scanner" ? this.scanners : this.strings);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    let failures = 0;
    const drain = (group: Set<NativeLease<NativeDisposable>>) => {
      while (group.size > 0) {
        const child = group.values().next().value!;
        try { child.dispose(); }
        catch { failures = Math.min(65_535, failures + 1); }
      }
    };
    drain(this.scanners);
    drain(this.strings);
    if (failures > 0) throw new Error(`S4_ONIG_DISPOSE:${failures}`);
  }
}
