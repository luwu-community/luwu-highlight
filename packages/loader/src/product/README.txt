Verbatim copies of the start-up runtime from an earlier, unpublished version of the Luwu playground:
- lexical-runtime/src: the S4 page supervisor and the worker selector with their dependencies;
- language-luwu/src/canary.ts, here luwuCanary.ts: the canary's probe data;
- lexical-oniguruma/src (without index.ts), here oniguruma/: the Oniguruma fallback provider.
Do not edit: COPIED.sha256 pins them (sha256sum -c COPIED.sha256). Their `@luwu/lexical-contract` imports are
types only and resolve to packages/provider/src/contract through tsconfig paths. The worker bundle aliases
`vscode-textmate` to packages/textmate/src/core.ts.
