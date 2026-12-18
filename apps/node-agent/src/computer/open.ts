import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { win32 as path } from "node:path";

/**
 * Open an app, a folder or a web page without a shell. Names come from a fixed table, as in
 * Opensky (saadkamal/opensky@4c1b65e, MIT): app/windows-apps.js and app/headless/open.js. No PATH
 * search, so a shell or script host can never be opened this way.
 */

const env = process.env;
const programFiles = [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"]].filter(
  (root): root is string => root !== undefined,
);
const office = (exe: string) =>
  programFiles.flatMap((root) => [
    path.join(root, "Microsoft Office", "root", "Office16", exe),
    path.join(root, "Microsoft Office", "Office16", exe),
  ]);
const installed = (...relative: string[]) =>
  programFiles.map((root) => path.join(root, ...relative));
const system = (exe: string) => [path.join(env.SystemRoot ?? "C:\\Windows", "System32", exe)];

const APPS: Record<string, () => string[]> = {
  chrome: () => installed("Google", "Chrome", "Application", "chrome.exe"),
  edge: () => installed("Microsoft", "Edge", "Application", "msedge.exe"),
  firefox: () => installed("Mozilla Firefox", "firefox.exe"),
  word: () => office("WINWORD.EXE"),
  excel: () => office("EXCEL.EXE"),
  powerpoint: () => office("POWERPNT.EXE"),
  outlook: () => office("OUTLOOK.EXE"),
  vscode: () => [
    ...installed("Microsoft VS Code", "Code.exe"),
    path.join(env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe"),
  ],
  notepad: () => system("notepad.exe"),
  calculator: () => system("calc.exe"),
  paint: () => system("mspaint.exe"),
  spotify: () => [path.join(env.APPDATA ?? "", "Spotify", "Spotify.exe")],
};
const ALIASES: Record<string, string> = {
  "google chrome": "chrome",
  "microsoft edge": "edge",
  "vs code": "vscode",
  code: "vscode",
  "visual studio code": "vscode",
  calc: "calculator",
};
const FOLDERS = ["desktop", "downloads", "documents", "pictures", "videos", "music"];

export const OPENABLE = [...Object.keys(APPS), ...FOLDERS, "https:// links"].join(", ");

function detach(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore", shell: false });
    child.once("error", () => reject(new Error(`could not open ${path.basename(file)}`)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export async function openTarget(target: string): Promise<void> {
  const explorer = path.join(env.SystemRoot ?? "C:\\Windows", "explorer.exe");
  if (/^https?:\/\/[^\s"]+$/i.test(target)) {
    new URL(target);
    return detach(explorer, [target]);
  }
  const name = target.trim().toLowerCase();
  if (FOLDERS.includes(name)) {
    const dir = path.join(homedir(), name[0]!.toUpperCase() + name.slice(1));
    if (!existsSync(dir)) throw new Error(`no ${name} folder`);
    return detach(explorer, [dir]);
  }
  const app = APPS[ALIASES[name] ?? name];
  if (!app) throw new Error(`open knows ${OPENABLE}`);
  const file = app().find((candidate) => existsSync(candidate));
  if (!file) throw new Error(`${target} is not installed in a standard place`);
  return detach(file, []);
}
