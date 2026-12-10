/*
  Bounded variant specs. A grammar carries no variant table of its own: the
  asset build recognises each scanner source (familySources.ts) and stores
  its spec in asset G, and the runtime builds the executor from the spec.

  Class bodies and literals keep their source spelling, escapes included, so
  a spec renders back to its scanner source byte for byte.
*/

export type FamilyId =
  | "luwu-run-lookahead-v1"
  | "luwu-complex-type-scope-end-v2"
  | "luwu-identifier-before-colon-v1"
  | "luwu-optional-prefix-brace-v1"
  | "luwu-delimited-link-v1"
  | "luwu-line-start-keyword-v1"
  | "luwu-line-start-declaration-v1"
  | "luwu-line-start-fence-v1"
  | "luwu-keyword-follower-v1"
  | "luwu-item-name-v1";

// What follows ^\s*(keyword)\s+ in a line-start declaration.
export type DeclarationTail =
  | { readonly kind: "word"; readonly word: string } // (word)\b
  | { readonly kind: "name"; readonly except: readonly string[] }; // (?!(?:except|...)\b)(identifier)\b(?=\s*(?::|;|--|$))

// Every arm but "here" is tested where the whitespace run from the candidate ends.
export type RunArm =
  | { readonly kind: "keyword"; readonly word: string } // \s*word\b
  | { readonly kind: "set"; readonly body: string } // \s*[body]
  | { readonly kind: "here"; readonly body: string } // [body] at the candidate itself
  | { readonly kind: "notFollowedBy"; readonly unit: string; readonly next: string } // \s*unit(?!next)
  | { readonly kind: "lineEnd" }; // \s*$

// What follows ^\s*(head) in a line-start fence line.
export type FenceTail =
  | { readonly kind: "unlessFence"; readonly fence: string } // (?!\s*fence)
  | {
    // \s*(fence info)\s*$: the info word, its last unit optional when lastOptional, all of it optional when optional
    readonly kind: "fence";
    readonly fence: string;
    readonly info: string;
    readonly lastOptional: boolean;
    readonly optional: boolean;
  };

// Where a keyword-follower arm's keyword may start.
export type FollowerLead =
  | { readonly kind: "notAfter"; readonly body: string } // (?<![body])\b
  | { readonly kind: "lineStart" }; // ^\s*\b

// What may start where the whitespace run after the keyword ends.
export type Follower =
  | { readonly kind: "word"; readonly word: string } // word\b
  | { readonly kind: "signedDigit" } // -?\d
  | { readonly kind: "set"; readonly body: string } // [body]
  | { readonly kind: "notSpaceOrSet"; readonly body: string } // [^\sbody]
  | { readonly kind: "nameThen"; readonly words: readonly string[] }; // [a-zA-Z_][a-zA-Z0-9_]*\s+(?:word|...)\b

export interface FollowerArm {
  readonly lead: FollowerLead;
  readonly keyword: string;
  readonly followers: readonly Follower[];
}

export type RunAlternative =
  | { readonly kind: "lookahead"; readonly arms: readonly RunArm[] } // (?=arm|arm...)
  | { readonly kind: "lineStartUnless"; readonly body: string }; // ^(?!\s*[body])

export type VariantSpec =
  | {
    readonly family: "luwu-run-lookahead-v1";
    readonly alternatives: readonly RunAlternative[];
  }
  | {
    readonly family: "luwu-complex-type-scope-end-v2";
    readonly keywords: readonly string[]; // The \b(?:...)\b list, in source order
    readonly externType: boolean; // Line-start type arm also takes (declare )?extern type
    readonly exportAlone?: true; // Line-start type arm is \b(?:export|type)\b, not \b(?:export\s+)?type\b
  }
  | { readonly family: "luwu-identifier-before-colon-v1" }
  | {
    // (prefix)?\s*(brace)
    readonly family: "luwu-optional-prefix-brace-v1";
    readonly prefix: string;
    readonly brace: string;
  }
  | {
    // (open1)([^close1Class\n]*)(close1)(open2)([^close2Class\n]*)(close2)
    readonly family: "luwu-delimited-link-v1";
    readonly open1: string;
    readonly close1Class: string;
    readonly close1: string;
    readonly open2: string;
    readonly close2Class: string;
    readonly close2: string;
  }
  | {
    // ^\s*\b(keyword)\b(?=\s+[a-zA-Z_]), with |\s*\( before the last ) when paren is set
    readonly family: "luwu-line-start-keyword-v1";
    readonly keyword: string;
    readonly paren?: true;
  }
  | {
    // ^\s*(keyword)\s+ and then the tail
    readonly family: "luwu-line-start-declaration-v1";
    readonly keyword: string;
    readonly tail: DeclarationTail;
  }
  | {
    // ^\s*(head) and then the tail
    readonly family: "luwu-line-start-fence-v1";
    readonly head: string;
    readonly tail: FenceTail;
  }
  | {
    // arm|arm..., each lead keyword\b(?=\s+(?:follower|...)), at least one of them a line-start arm
    readonly family: "luwu-keyword-follower-v1";
    readonly arms: readonly FollowerArm[];
  }
  | {
    // (?:^|(?<=[after]))\s*\b([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:[ends]|--|$)), after holding no word unit
    readonly family: "luwu-item-name-v1";
    readonly after: string;
    readonly ends: string;
  };
