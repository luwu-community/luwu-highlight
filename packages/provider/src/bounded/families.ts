import { createComplexTypeScopeEnd } from "./complexTypeScopeEnd";
import { createDelimitedLink } from "./delimitedLink";
import { createIdentifierBeforeColon } from "./identifierBeforeColon";
import { createItemName } from "./itemName";
import { createKeywordFollower } from "./keywordFollower";
import { createLineStartDeclaration } from "./lineStartDeclaration";
import { createLineStartFence } from "./lineStartFence";
import { createLineStartKeyword } from "./lineStartKeyword";
import { createOptionalPrefixBrace } from "./optionalPrefixBrace";
import { createRunLookahead } from "./runLookahead";
import type { BoundedAlgorithm, WorkObserver } from "./shared";
import type { VariantSpec } from "./variants";

// The slot is the variant's index in the asset; per-line state (the complex-type table) is keyed by it.
export function createVariantAlgorithm(
  spec: VariantSpec,
  slot: number,
  observer?: WorkObserver,
): BoundedAlgorithm {
  switch (spec.family) {
    case "luwu-run-lookahead-v1":
      return createRunLookahead(spec.alternatives, observer);
    case "luwu-complex-type-scope-end-v2":
      return createComplexTypeScopeEnd(spec, slot, observer);
    case "luwu-identifier-before-colon-v1":
      return createIdentifierBeforeColon(observer);
    case "luwu-optional-prefix-brace-v1":
      return createOptionalPrefixBrace(spec.prefix, spec.brace, observer);
    case "luwu-delimited-link-v1":
      return createDelimitedLink(spec, observer);
    case "luwu-line-start-keyword-v1":
      return createLineStartKeyword(spec.keyword, spec.paren === true, observer);
    case "luwu-line-start-declaration-v1":
      return createLineStartDeclaration(spec.keyword, spec.tail, observer);
    case "luwu-line-start-fence-v1":
      return createLineStartFence(spec.head, spec.tail, observer);
    case "luwu-keyword-follower-v1":
      return createKeywordFollower(spec.arms, observer);
    case "luwu-item-name-v1":
      return createItemName(spec.after, spec.ends, observer);
  }
}
