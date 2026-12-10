import type { ProviderIdentity } from "./identity";

export interface LexicalProviderPolicyEntry {
  readonly role: "preferred" | "fallback";
  readonly identity: ProviderIdentity;
}

export interface LexicalLanguageProfileDescriptor {
  readonly languageId: string;
  readonly profileId: string;
  readonly providerPolicy: readonly LexicalProviderPolicyEntry[];
}
