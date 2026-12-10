// Checks THIRD_PARTY_NOTICES.md against the tree: every file a `- **License text:**` bullet names exists, and each
// license text copied from a dependency is still that dependency's file byte for byte. A host composing its own
// notices reads those files.
//   bun tools/notices.ts
import { existsSync, readFileSync } from "node:fs";
import { NODE_MODULES, REPO } from "./shared/paths.ts";

/** Copies of dependencies' license texts, by repository path, with the dependency file each copies. */
const COPIED: Readonly<Record<string, string>> = {
  "packages/loader/licenses/vscode-oniguruma/LICENSE.txt": `${NODE_MODULES}/vscode-oniguruma/LICENSE.txt`,
  "packages/loader/licenses/vscode-oniguruma/NOTICES.txt": `${NODE_MODULES}/vscode-oniguruma/NOTICES.txt`,
};

const notices = readFileSync(`${REPO}/THIRD_PARTY_NOTICES.md`, "utf8");
const named = [...notices.matchAll(/^- \*\*License text:\*\*(.*(?:\n {2,}.*)*)/gm)].flatMap((m) => [...m[1]!.matchAll(/`([^`\s]+\/[^`\s]+)`/g)].map((p) => p[1]!));
const problems: string[] = [];
if (named.length === 0) problems.push("no License text bullet names a file");
for (const path of named) if (!existsSync(`${REPO}/${path}`)) problems.push(`a License text bullet names ${path}, which does not exist`);
for (const [copy, source] of Object.entries(COPIED)) {
  if (!named.includes(copy)) problems.push(`${copy} is a copied license text no License text bullet names`);
  else if (!existsSync(source) || !readFileSync(source).equals(readFileSync(`${REPO}/${copy}`))) problems.push(`${copy} is not ${source} byte for byte`);
}
if (problems.length > 0) { for (const p of problems) console.error(`notices: ${p}`); process.exit(1); }
console.log(`notices: ${named.length} license texts named, each present; ${Object.keys(COPIED).length} copies match their dependency`);
