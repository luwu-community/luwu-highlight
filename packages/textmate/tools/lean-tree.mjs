// Rebuilds the lean vscode-textmate tree from a clone of the v9.3.2 tag: src/ without tests, LF line endings,
// then patches/00-lean.diff. The fork's edits (tools/edits/, tools/patch-ba.mjs) start from this tree.
//   node tools/lean-tree.mjs <clone> <out dir>
import { execFileSync } from "node:child_process";
import { cpSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [clone, out] = process.argv.slice(2);
if (!clone || !out) throw new Error("usage: node tools/lean-tree.mjs <clone> <out dir>");
const head = execFileSync("git", ["-C", clone, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (head !== "25b68dad91920b1ed79d357534b8c4582f62d80d") throw new Error(`clone is not v9.3.2: ${head}`);
rmSync(out, { recursive: true, force: true });
cpSync(join(clone, "src"), out, { recursive: true });
rmSync(join(out, "tests"), { recursive: true, force: true });
(function lf(dir) {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) lf(path);
		else writeFileSync(path, readFileSync(path, "utf8").replaceAll("\r\n", "\n"));
	}
})(out);
const patch = resolve(dirname(fileURLToPath(import.meta.url)), "../patches/00-lean.diff");
execFileSync("git", ["-c", "core.autocrlf=false", "apply", "-p1", patch], { cwd: out, stdio: "inherit" });
console.log(`lean tree at ${out}`);
