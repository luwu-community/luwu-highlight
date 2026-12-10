import type { LexicalString } from "@luwu/lexical-contract";
import { OnigString } from "vscode-oniguruma";
import { type NativeLease, NativeOwner } from "./lifecycle";

const strings = new WeakMap<LexicalString, NativeLease<OnigString>>();

export function createOwnedString(content: string, owner: NativeOwner): LexicalString {
  owner.assertLive();
  if (typeof content !== "string") throw new Error("S4_ONIG_STRING");
  const lease = owner.adopt(new OnigString(content), "string");
  const wrapper: LexicalString = Object.freeze({
    get content() { return lease.get().content; },
    dispose: () => lease.dispose(),
  });
  strings.set(wrapper, lease);
  return wrapper;
}

export function ownedStringLease(value: LexicalString, owner: NativeOwner): NativeLease<OnigString> {
  const lease = strings.get(value);
  if (lease === undefined) throw new Error("S4_ONIG_FOREIGN_STRING");
  lease.get(owner);
  return lease;
}
