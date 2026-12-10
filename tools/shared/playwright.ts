// Loads playwright-core 1.62.1 so it drives the browser builds
// that are actually installed. It expects firefox-1538 and webkit-2336; this
// machine has firefox-1509 (Firefox 146.0.1) and webkit-2248. Both adjustments
// are made in memory; nothing on disk changes:
//  1. browsers.json is served from require.cache with the installed revisions,
//     which fixes the executable paths and turns on WebKit's frame-session
//     protocol that playwright-core gates on revisions 2245-2255.
//  2. WebKit 2248 rejects the PushAPIEnabled page setting, so that one call in
//     coreBundle.js may fail (sendMayFail).
// Firefox 146 rejects viewport.isMobile, so contexts are created with
// viewport: null (see run.ts).
// "chrome" and "moz-firefox" drive the browsers installed on the system
// (Chrome stable over CDP, release Firefox over WebDriver BiDi) and need no
// adjustment.
import Module, { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
const REQUIRE = createRequire(import.meta.url);

export const PLAYWRIGHT_CORE = dirname(REQUIRE.resolve("playwright-core/package.json")).replaceAll("\\", "/");
const STORE = `${process.env.PLAYWRIGHT_BROWSERS_PATH ?? `${process.env.LOCALAPPDATA ?? `${homedir()}/AppData/Local`}/ms-playwright`}`.replaceAll("\\", "/");
const PUSH_API = 'session2.send("Page.overrideSetting", { setting: "PushAPIEnabled"';

export type BrowserName = "chromium" | "firefox" | "webkit" | "chrome" | "moz-firefox";
export const BROWSERS: readonly BrowserName[] = ["chromium", "firefox", "webkit", "chrome", "moz-firefox"];
/** Engine family, for launch arguments that differ between Chromium, Gecko and WebKit. */
export const family = (b: BrowserName): "chromium" | "firefox" | "webkit" => (b === "chrome" ? "chromium" : b === "moz-firefox" ? "firefox" : b);
const PROGRAM_FILES = (process.env.ProgramFiles ?? "C:/Program Files").replaceAll("\\", "/");
/** Where Playwright's chrome and moz-firefox channels find the system browsers on Windows. */
const SYSTEM: Partial<Record<BrowserName, string>> = {
  chrome: `${PROGRAM_FILES}/Google/Chrome/Application/chrome.exe`,
  "moz-firefox": `${PROGRAM_FILES}/Mozilla Firefox/firefox.exe`,
};
export interface Driver {
  launch(name: BrowserName): Promise<any>;
  executablePath(name: BrowserName): string;
  /** Installed revision per browser and the adjustments applied. */
  readonly revisions: Record<string, { expected: string; used: string }>;
  readonly patches: string[];
}

/** Highest installed revision of `dir-<rev>` in the store, or null. */
function installedRevision(dir: string): string | null {
  if (!existsSync(STORE)) return null;
  const revs = readdirSync(STORE).map(n => n.match(new RegExp(`^${dir}-(\\d+)$`))?.[1]).filter((r): r is string => !!r);
  return revs.length ? revs.sort((a, b) => Number(b) - Number(a))[0]! : null;
}

let driver: Driver | null = null;
export function loadPlaywright(): Driver {
  if (driver) return driver;
  const require = createRequire(`${PLAYWRIGHT_CORE}/index.js`);
  const patches: string[] = [];
  const revisions: Driver["revisions"] = {};

  const browsersJson = require.resolve(`${PLAYWRIGHT_CORE}/browsers.json`);
  const json = JSON.parse(readFileSync(browsersJson, "utf8"));
  for (const b of json.browsers) {
    if (!["chromium", "firefox", "webkit"].includes(b.name)) continue;
    const expected = String(b.revision);
    const used = existsSync(`${STORE}/${b.name}-${expected}`) ? expected : installedRevision(b.name) ?? expected;
    revisions[b.name] = { expected, used };
    if (used !== expected) {
      b.revision = used;
      delete b.revisionOverrides;
      delete b.browserVersion;
      patches.push(`${b.name} revision ${expected} -> ${used}`);
    }
  }
  require.cache[browsersJson] = { id: browsersJson, filename: browsersJson, loaded: true, exports: json } as any;

  const coreBundle = require.resolve(`${PLAYWRIGHT_CORE}/lib/coreBundle.js`);
  let source = readFileSync(coreBundle, "utf8");
  if (source.includes(PUSH_API)) {
    source = source.replace(PUSH_API, PUSH_API.replace("session2.send(", "session2.sendMayFail("));
    patches.push("webkit PushAPIEnabled setting may fail");
    const m: any = new (Module as any)(coreBundle, null);
    m.filename = coreBundle;
    m.paths = (Module as any)._nodeModulePaths(dirname(coreBundle));
    m._compile(source, coreBundle);
    m.loaded = true;
    require.cache[coreBundle] = m;
  }

  const pw = require(`${PLAYWRIGHT_CORE}/index.js`);
  const firefoxPrefs = { "dom.max_script_run_time": 0, "dom.max_chrome_script_run_time": 0 };
  const launchers: Record<BrowserName, () => Promise<any>> = {
    // New headless mode on the full Chromium build rather than the headless shell.
    chromium: () => pw.chromium.launch({ headless: true, channel: "chromium" }),
    firefox: () => pw.firefox.launch({ headless: true, firefoxUserPrefs: firefoxPrefs }),
    webkit: () => pw.webkit.launch({ headless: true }),
    // Browsers installed on the system: Chrome stable over CDP, release Firefox over WebDriver BiDi.
    chrome: () => pw.chromium.launch({ headless: true, channel: "chrome" }),
    "moz-firefox": () => pw.firefox.launch({ headless: true, channel: "moz-firefox", firefoxUserPrefs: firefoxPrefs }),
  };
  driver = {
    revisions,
    patches,
    launch: (name) => launchers[name](),
    executablePath: (name) => SYSTEM[name] ?? pw[name].executablePath(),
  };
  return driver;
}
