import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, type Line, readJson, ROOT } from "../harness.ts";

const NAME = "@codemirror/view";

export interface Pin {
  file: string;
  field: string;
  version: string;
}

function manifests(): string[] {
  const out = [join(ROOT, "package.json")];
  for (const group of ["packages", "apps"]) {
    for (const entry of readdirSync(join(ROOT, group), { withFileTypes: true })) {
      const path = join(ROOT, group, entry.name, "package.json");
      if (entry.isDirectory() && existsSync(path)) out.push(path);
    }
  }
  return out;
}

function pins(): Pin[] {
  const found: Pin[] = [];
  for (const file of manifests()) {
    const json = readJson(file);
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const version = json[field]?.[NAME];
      if (typeof version === "string") found.push({ file: file.slice(ROOT.length + 1).replace(/\\/g, "/"), field, version });
    }
  }
  return found;
}

const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });

export function checkUpgraded(found: Pin[]): void {
  check(found.length > 0, `no manifest names ${NAME}`);
  const versions = new Set(found.map((p) => p.version));
  check(versions.size === 1, `the manifests disagree: ${found.map((p) => `${p.file} ${p.field} ${p.version}`).join(", ")}`);
  const [version] = [...versions] as [string];
  const match = /^6\.43\.(\d+)$/.exec(version);
  check(match, `${NAME} is pinned as ${version}, not an exact 6.43.x`);
  check(Number(match[1]) > 9, `${NAME} is still ${version}`);
}

export function checkOneCopy(lock: string, found: Pin[]): void {
  const resolved = new Set([...lock.matchAll(/"@codemirror\/view@(\d+\.\d+\.\d+)"/g)].map((m) => m[1]!));
  check(resolved.size === 1, `bun.lock resolves ${resolved.size} versions of ${NAME}: ${[...resolved].join(", ")}`);
  const pinned = new Set(found.map((p) => p.version));
  check([...pinned].every((v) => resolved.has(v)), `bun.lock resolves ${[...resolved].join(", ")} but the manifests pin ${[...pinned].join(", ")}`);
}

export function checkOwnChange(mover: string | undefined, files: string[]): void {
  check(mover, `no commit moves the ${NAME} pin in packages/codemirror/package.json`);
  const others = files.filter((f) => !/(^|\/)package\.json$/.test(f) && f !== "bun.lock");
  check(others.length === 0, `the commit ${mover.slice(0, 7)} that moves the pin also changes ${others.join(", ")}`);
}

export const lines: Line[] = [
  {
    item: "10",
    words: "Upgrade @codemirror/view with the playground ... From 6.43.9 to the latest 6.43.x",
    async run() {
      checkUpgraded(pins());
    },
  },
  {
    item: "10",
    words: "the one-copy rule ties the two repositories (one resolved @codemirror/view, the manifests' version)",
    async run() {
      checkOneCopy(readFileSync(join(ROOT, "bun.lock"), "utf8"), pins());
    },
  },
  {
    item: "10",
    words: "From 6.43.9 to the latest 6.43.x (the latest)",
    notRun: "needs the npm registry; the suite stays offline",
    async run() {},
  },
  {
    item: "10",
    words: "as its own change (the commit that moves the pin changes only manifests and bun.lock)",
    async run() {
      const commits = git("log", "--format=%H", "--", "packages/codemirror/package.json").split("\n").filter(Boolean);
      const mover = commits.find((sha) => {
        const diff = git("show", "--format=", sha, "--", "packages/codemirror/package.json");
        return /^-.*"@codemirror\/view"/m.test(diff) && /^\+.*"@codemirror\/view"/m.test(diff);
      });
      checkOwnChange(mover, mover ? git("show", "--name-only", "--format=", mover).split("\n").filter(Boolean) : []);
    },
  },
];
