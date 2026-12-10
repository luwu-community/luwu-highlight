import type {
  LexicalProvider,
  LexicalString,
} from "@luwu/lexical-contract";
import type { IOnigLib } from "vscode-textmate";

export function toTextMateOnigLib(provider: LexicalProvider): IOnigLib {
  return {
    createOnigString: (value) => provider.createOnigString(value),
    createOnigScanner: (sources) => {
      const scanner = provider.createOnigScanner(sources);
      return {
        findNextMatchSync(value, startPosition, options) {
          return scanner.findNextMatchSync(
            value as string | LexicalString,
            startPosition,
            options,
          );
        },
        dispose: () => scanner.dispose(),
      };
    },
  };
}
